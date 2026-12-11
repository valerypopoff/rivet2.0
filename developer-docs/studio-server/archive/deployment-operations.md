# Deployment operation contracts

The deployment command is `deploy/studio-server/scripts/deploy-kubernetes-release.mjs`.
It never automatically starts a provider rehearsal. An
operator must explicitly select the context, release and namespace and confirm
the release name. The clean tracked checkout, exact promoted manifest source,
chart fingerprint, immutable images and schema controls remain mandatory.

The **Release Rivet** Actions workflow supplies those fixed inputs from an
existing Build Images run and successful reusable-staging qualification. Its
protected production action runs this command once; `deploy_production=false`
stops at publication. See [automated qualification](automated-runtime-qualification.md).

The [December 2 release preparation](../release-preparation-2026-12-02.md) records
the package-version changes and the current develop-only delivery boundary.

## Hosted recording-storage coordination

The qualified-release library invokes `recording-transition-command.mjs`, which
loads `withRecordingStorageTransition` from that exact qualified API workspace.
The standalone `studio-server:recordings:guard-transition` command shares this
lifetime. It owns the read-only settings lookup, recording advisory lock,
restore-serving lease, encoding inventory and ephemeral checked loopback guard.
The deployment CLI remains authoritative for installed/candidate/checkpoint
compatibility and checks the live guard before consequential operations.

The existing protected, immutable installation JSON can carry this optional
`recordingTransition` object. This example contains synthetic references only:

```json
{
  "recordingTransition": {
    "protocol": 1,
    "identity": {
      "context": "reviewed-production-context",
      "namespace": "rivet",
      "release": "rivet",
      "namespaceUid": "reviewed-production-namespace-uid"
    },
    "storageIdentity": "0000000000000000000000000000000000000000000000000000000000000000",
    "settings": {
      "databaseUrl": { "kubernetesSecret": { "name": "operator-settings", "key": "database-url" } },
      "encryptionKey": { "kubernetesSecret": { "name": "operator-settings", "key": "encryption-key" } },
      "sslMode": "require"
    },
    "proxy": {
      "source": "gs://reviewed-tools/cloud-sql-proxy-linux-amd64#123",
      "sha256": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      "instance": "reviewed-project:reviewed-region:reviewed-database",
      "port": 15432,
      "databaseHost": "canonical-database.example.test",
      "databasePort": 5432,
      "sslMode": "disable"
    }
  }
}
```

Identity must match the protected context, namespace, release and namespace UID.
That binding is validated before any credential request; subsequent guard
identity uses the validated configuration snapshot.
`storageIdentity` is the existing `recordingStorageIdentity` SHA-256 of canonical
database/object-storage location; calculate it from reviewed installed settings.
It does not certify a database server independently of the reviewed transport
and queried restore-installation identity. The all-zero example is no approval.

Each credential is exactly one of `{ "value": "..." }`,
`{ "environment": "NAMED_VARIABLE" }`, or the Kubernetes Secret reference above.
Environment references must already be available to the protected runner;
setup does not invent their values. Kubernetes references use a fixed read in
the bound namespace/context and require fresh runner access. Optional
`previousEncryptionKey` uses the same reference shape. Reads decrypt with the
current/previous keys without initializing, rotating or timestamping settings.
Copied Windows environments retain native case-insensitive lookup, including
transition configuration/hash and kubectl bindings. Duplicate case aliases use
Node's first sorted key; filtering removes every matching guard, configuration
path or bootstrap-key alias before invoking the CLI. Linux lookup and filtering
remain case-sensitive. Neither path mutates the caller's environment.
Both SSL modes accept only `disable`, `require` or `verify-full`.
Credential values from literal, environment and Kubernetes references share one
bounded validation/normalization path. It trims outer whitespace like the
existing settings reader, including LF/CRLF left by secret files, while
preserving internal key text. Credential values remain private; this does not
relax newline restrictions on exported paths or installation metadata.

Put the database host and optional port in the PostgreSQL URL authority and name
the database in its path. An omitted port means 5432; configured connections use
that explicit port rather than inheriting `PGPORT` or `PGDATABASE` from the runner.
Configured bootstrap and decrypted managed-storage URLs reject `host`/`port`
query overrides and an absent hostname: the driver can otherwise select a
different target from the reviewed canonical location or bypass a proxy rewrite.
Unrelated parameters such as `application_name` remain supported. This check
does not change recording-storage identity hashes or persisted receipt formats.

Operator connections enforce the existing 15-second statement timeout even when
the URL supplies `statement_timeout` or startup `options`. The settings reader
also enforces read-only startup; converter connections retain write access.
Other startup options, including a configured search path and the driver's
last-value precedence for repeated `options`, remain supported. These bounds
belong to maintenance connections, outside application request handling.

The transition inventory still scans both current recording keys and retained
run-evidence manifests. It parses the final artifact envelope with text/array
operations, checking the 64-character lowercase hexadecimal hash and both
nonempty decimal size fields without numeric casts. Legacy keys require the
identity reader; malformed envelopes and unknown encodings still block the
transition. No rows, historical evidence or safety checks are skipped. The
real PostgreSQL transition contract covers both sources, missing keys, repeated
envelope markers, large/zero-padded sizes and malformed fields.

Omit `proxy` for direct connectivity. Otherwise use a reviewed Cloud SQL Auth
Proxy instance and binary appropriate to the runner. Hosted setup downloads
`source` at its exact object generation, verifies SHA-256, and gives the binary
a private executable path. Local operators can instead provide an absolute
`executable` with the same checksum. The operator checks the binary again,
starts it without a shell and waits for its own readiness message. It redirects
only connections whose canonical host/port match the reviewed mapping. Settings
and coordination share that transport; storage identity retains canonical
locations. A proxy does not grant network or database access by itself.

Setup writes a bounded private `recording-transition.json` below
`$RUNNER_TEMP/rivet-production`, outside the recursively archived deployment
packet. It exports `RIVET_RECORDING_TRANSITION_CONFIGURATION` and its SHA-256;
the file also binds the immutable installation reference. POSIX mode is 0600;
Windows setup removes inherited configuration-file ACLs and grants the current
SID, SYSTEM and administrators. Standalone configuration files must receive
equivalent private protection. No command text, module hook or arbitrary
environment map is accepted in this data.

The guard capability is passed only to the exact qualified CLI. Neither its URL
nor resolved credentials are saved in `recording-transition.json` deployment
evidence. That receipt records installation/configuration binding, required
encodings, command invocation and completion; existing private CLI journals
retain detailed recovery facts. Missing required configuration or failed
coordination cannot fall back to raw deployment. Legacy installations without
configuration retain the raw path, whose fresh installed-contract check still
refuses any release requiring coordination.

Before invoking the CLI, the configured qualified-release bridge writes and
flushes an immutable
`recording-transition-intent.json` beside the final receipt. It contains the
reviewed binding, installation reference and live encoding inventory, with
`guardPrepared=true`, `commandInvoked=false` and `completed=false`. The existing
CLI archive captures this intent before workload mutation, so controller loss
cannot leave only an empty transition outcome file. An intent is evidence that
the command may have started; it never proves completion or permits replay.
Failure to persist it prevents CLI invocation. It contains no credentials or
guard capability. The separate final receipt retains its existing outcome fields.

Production-only preflight uses this same connection and lease preparation, then
the original `--preflight-only` route. It releases temporary session locks and
transport afterwards. It does not consume the production apply fence, update
settings/data, capture a backup, apply Helm or run application fixtures. Apply
must acquire coordination and repeat fresh checks independently.

Cancellation and lease/proxy loss reach the existing managed command runner.
Linux owns the CLI process group and begins strict descendant settlement at
the CLI's exit, then still awaits output closure. A descendant retaining its
parent's output pipe must not hold the completed command open indefinitely.
Strict Windows commands use a kernel Job Object assigned during process creation
with an explicit inherited-handle list.

The Windows database proxy uses the same supervisor. Closing its owner-only
stdin write end requests shutdown; the supervisor terminates the job and checks
that it has zero active processes before returning success. Proxy exit without
that request, failed confirmation or a hung supervisor remains a failure. The
owner retains the five-second shutdown deadline and kills an overdue supervisor;
`KILL_ON_JOB_CLOSE` also fences its descendants. This avoids spawning `taskkill`
and enumerating the global process tree during proxy cleanup. Existing adapter
shutdown owners and journaled CLI observer-retention rules remain separate.
Shutdown errors distinguish an expired supervisor deadline from its exit status,
without including credentials, arguments or proxy output.

Cancellation rejects even a cooperative zero exit. Shutdown uncertainty remains
a failure, and interruption during final proxy cleanup also prevents a successful
wrapper result. An already-completed remote operation is observed through its
original journal; a late cancellation does not authorize replay.
An ordinary nonzero journaled CLI failure can intentionally retain its
original acceptance observer for `--acceptance-only` recovery; do not kill that
observer, replace its receipt or replay apply. Existing detached/remote observer
settlement proofs remain separate from local command-tree shutdown.

Local implementation and tests do not activate this path in production. Publish
a new immutable private installation version if connection/tool configuration
changes, qualify repaired source through the maintained build/staging gates,
then run a fresh protected production-only preflight. Review its concrete result
before an independently authorized apply. Old qualified sources are not patched
in place. After an uncertain outcome, observe/recover the original journal and
preserve local/cloud replay fences before considering another operation.

## Activation and recovery

For the interrupted production pre-template recovery, source/public health and
bridge drainage are different observations. NGINX `Reading + Writing - 1`
subtracts only the current local status request; `Waiting` is idle keepalive.
An SSE/WebSocket connection can remain in `Writing` without representing an
active workflow. Conversely, terminal fixture recordings do not establish that
every connection is disposable. Keep unidentified connections protected.
For this original operation, the user subsequently accepted loss of exactly
the recorded `qtfst` connection. The private packet binds its Pod UID and both
TCP endpoints, permits at most that one connection, and still rejects additional
or different activity. That exception neither qualifies the failed rollout nor
waives any recording or ownership check.

The operation-specific private controller now uses bridge probes only where
needed, records per-Pod identity/counters, and permits bounded re-observation
only for explicitly classified read-only Kubernetes transport failures. Every
unavailable sample resets the stability interval. Semantic/ownership/data
failures stop immediately, and unknown writes retain the original no-replay
contract. Retain the 20-minute invocation cap, 360-second protected source
observation, ten-second zero-activity check, 420-second proxy preStop and
600-second Pod grace. Check activity again before Deployment withdrawal and
require the full grace plus 120 seconds for remaining closure before deletion.

A runtime repair changes the private packet digest. Use a checked tooling-only
continuation that reconstructs the original digest with its original runtime
hashes; all other fields must remain identical. Keep the original journal and
acknowledged effects, require approval for the new packet, and never rewrite an
old receipt to claim newer code was approved. The stopped pre-delete variant
supports read-only admission of its exact restored route/policy, original
identities, absent project and preserved recordings; a nonzero bridge count
blocks readiness before claiming a lease. Partial deletion needs its own
state-specific review, not this pre-delete admission shortcut. The governing
[R6.4 plan](ci-scheduler-isolation-plan.md) records the current evidence and
remaining recovery gates. These private operator changes are not an
application deployment or a successful release qualification.

The December 8 accepted-loss invocation stopped after its recorded Deployment
withdrawal when the native Google credential approached expiry. Read-only
reconciliation proved the Deployment and all four bridge Pods absent; its
original DELETE intent remains authoritative. The revised private runner
requires credentials to remain valid through the entire execution window.
A reviewed post-withdrawal admission accepts only the original PDB/Deployment
delete intents and verifies current object/Pod absence, original serving owners,
restored route/policy, all 373 recording hashes and the still-owned cloud fence.
After this proof, remaining cleanup does not repeat the completed handoff wait
or Deployment DELETE. If a Pod remains or ownership differs, it stops. The
original 20-minute authorization is not extended implicitly: obtain a new
bounded window before continuing after its expiry.

The subsequent ten-minute cleanup reached physical absence of the bridge's
Kubernetes resources and Pods, then stopped on its deadline waiting for cloud
children. The remaining backend holds three empty NEGs; controller events
explicitly reject their deletion as in-use, despite no URL-map reference to that
backend. Waiting alone did not establish closure. Keep the HPA guard, temporary
access policy, journal and cloud fence until this dependency is resolved under
a separately reviewed bounded procedure. Do not strip finalizers or dispatch a
new release. The current exact state and numerical IDs are in the R6.4 plan.

Later read-only Google operation records confirmed automatic deletion of that
backend, health check and all three NEGs, shortly after the ten-minute window.
The recovery controller now distinguishes `awaiting-provider-cleanup` from both
successful cleanup and transport failure. It records exact remaining IDs and
dependency edges, joins bounded reads, and leaves the original fence intact.
After a short 30-second in-window observation, longer provider reconciliation
is observed read-only before requesting another execution. The original outer
deadlines and Pod drain/grace guarantees remain unchanged.

The private runner uses exit status 2 for `awaiting-provider-cleanup`; neither
that result nor a read-only `checkPassed: true` is completed cleanup. Failed
reads remain errors rather than absence. A provider response arriving after its
observation deadline is rejected even if it reports absence. The final result
must still explicitly confirm restoration before another release is considered.

The December 8 original recovery is complete: final execution and independent
verification passed within the separately approved ten-minute window, with
all original recordings preserved, original HPA restored, temporary resources
and fence absent, and the installed application unchanged. Normal autoscaling
can reuse the shared journal immediately after completion. A standalone closure
check must therefore verify the original content-addressed restoration and
fence-release receipts plus the real resource/settings state; it must not
require the old token to remain indefinitely in that mutable journal. Any
replacement record must validate as same-installation autoscaling, never an
unidentified rollout. This is cleanup completion, not production qualification.

Read-only admission also covers the actual post-Service-deletion journal and
frozen cloud identities. It rejects incomplete inventories, replacement IDs,
foreign references, unrecorded disappearance and changed source/HPA ownership.
It becomes ready only once all original cloud children are freshly confirmed
absent. An approved continuation then performs only remaining restoration and
verification, without repeating prior deletes. No direct provider-deletion
capability or finalizer edit was added. The subsequently approved continuation
completed in production; it does not qualify or deploy the candidate.

For operator-controlled, single-attempt staging activations, keep the repository
and `rivet-managed-staging` copies of `RIVET_AUTOMATED_QUALIFICATION_ENABLED`
closed between attempts. One operator command runs read-only preflight, checks
both flags and approved limits, and binds the application/tooling/source to the
fresh approval before enabling admission. Persist each write intent first,
enable and verify both flags, dispatch once, then monitor the recorded run.
When the approved application and tooling run IDs are equal, leave the workflow's
`tooling_run_id` input empty to select that build's embedded actor. Populate it
only for a separately published tooling run; the recorded approval still binds
both IDs in either case.
Close admission after the staging execution step captures its environment, or
when the workflow stops earlier. Never reopen a completed campaign.

Recovery observes the recorded run or uniquely identifies it by workflow, main
branch, actor, source and the frozen dispatch creation window. The private
operator limits that window to sixty seconds; a later same-source run cannot
stand in for the original dispatch. Check active statuses directly, including
queued/waiting runs outside the latest history page. Only reads receive bounded
retries; uncertain writes are not replayed. Interrupted closure may observe an
already-false flag and close an untouched scope. An issued close still reading
true requires explicit reconciliation. Keep private failure diagnostics and
simulate the complete activation/recovery path locally before a paid test.

Preflight exit codes distinguish ready (0), failed checks (1) and a known pending
handoff (2). Verify the exact tooling publication artifact, not an unrelated live
artifact. A zero-work proof needs execution workers, explicit zero metrics and
unchanged owner identities across sampling; only an explicit control backend is
exempt from that gauge. Report namespace identity separately from storage
durability, and secret metadata separately from unreadable payload contents.
Retained-work settlement waits for each sampled container's startup probe to
complete before reading its gauge. A Pod's `Running` phase alone is insufficient.
An already-started owner withdrawn from routing may be unready and must still
report explicit zero active work; missing metrics or failed execs never count as
zero. Settlement keeps its original deadline and does not replay execution.
Resolve the retained release from its verified rollout journal; connection
settings do not carry a Helm release name for Pod selectors.
Serial paired-pool recovery uses the journal's original execution replica count,
including its exact StatefulSet UID, when reconstructing the target configuration.
A retained surge Pod or cooperative scale-up must not change that configuration
digest. Live capacity remains independently observed and fenced; missing or
foreign original workload records block recovery instead of being guessed from
the current replica count. Parallel recovery retains its recorded pool plan.
Hosted setup and qualification still validate their actual settings and data.
Restoring the previous qualified channel during cleanup can require a reviewed
same-application metadata handoff before another dispatch. It does not require a
new baseline rollout or image build. Input-validation failure is not evidence
that a staging rollout ran and failed.
For an already published qualification, dispatch the same workflow with only
`qualified_publication_run_id` and `deploy_production=true`. Its production-only
mode skips build admission, staging and publication and checks out the exact
qualified tooling separately from the current workflow controller. It retains
the existing main-only federation, production environment, concurrency group,
immutable operation fence, live drift checks, recovery checkpoint and acceptance.
The controller does not replace qualified rollout code with current main code.
No local Linux/WSL runner, new image build or staging allowance is required.
See the qualification guide for the explicit cleanup-recovery receipt path.
The production CLI imports Node's strict assertion module explicitly. The source
gate also lints entry-point bindings. That lint script is a tooling input and
does not require rebuilding unchanged application images. Staging exercises the shared rollout
libraries, so it cannot establish that an otherwise unused production-only branch
has all its imports. For the already-qualified tooling revision `cf1bba99c` only,
the hosted controller supplies that same strict module through a Node preload to
the production CLI child. This compatibility binding repairs the missing import
without editing the qualified checkout, changing its fingerprint or skipping an
assertion. It sets no `NODE_OPTIONS` and is not applied to other commands or newer
tooling sources. The controller delegates the entire operation to that qualified
revision's existing `deployQualifiedRelease` implementation.
There is no separate readiness job. `--expected-installed-settings-digest`
compares the canonical live Helm settings already read by the command with the
qualification baseline, rejecting drift before adapters or Kubernetes writes.
The action also binds namespace UID, operator values, source, images and manifest.
The production principal must be able to list the complete namespace workload
inventory used by settlement: Deployments, StatefulSets, DaemonSets,
ReplicationControllers, CronJobs, ReplicaSets, Jobs, Pods and HPAs. Missing access
is a production installation prerequisite, even when the chart creates none of
that resource kind. Staging's different principal does not prove production
access. Keep the inventory complete; review and authorize any required RBAC
change separately instead of skipping denied resource types or retrying a rollout.
Installed-state preflight also permits a proxy HPA policy already matching the
exact qualified candidate on the same release-owned target. This covers an
independently approved minimum change before Helm has saved the new policy.
The installed policy remains valid until that change is applied; unrelated HPA
drift, foreign targets, unhealthy scaling, missing capacity and workload drift
still fail. Final rollout settlement always requires the actual rendered target.
Protected ordinary singleton HA updates overlap native proxy/web replacement
with backend/execution retirement. Only their template apply omits Helm's
broad resource wait; the pre-upgrade schema hook remains enabled and blocking.
An acknowledged apply must pass `ha-template-readiness.json`: desired OnDelete
templates and their observed generations/revisions, plus a ready candidate
controller when configured. Stale ready Pods cannot stand in for that controller.
Guard overlays merge `ha.executionPools` fields into the reviewed values rather
than replacing that object. Active-slot/retiring-count guards must preserve the
temporary surge allowance. A native Helm regression renders the merged overlay
with a nonzero surge and the exact connection budget; a mismatching applied
controller configuration remains a hard stop before retiring old workers.
Deployment failure conditions apply only after its current generation has been
observed. A prior rollout's `Progressing=False` status must not reject a newly
applied candidate before controller acknowledgement; the existing deadline bounds
that wait. A current-generation failure still stops immediately.
The shared frontend join then requires candidate availability, completed old-Pod
termination, the approved HPA bounds and strict regional health before traffic
or autoscaler restoration. Final Helm wait, settlement, accepted-work draining
and application acceptance remain required. Maintenance, topology/pool transitions
and other HA profiles retain their existing wait behavior.

Independent ingress observations use at most four concurrent read tasks and
settle all started tasks on failure. Object reads are deduplicated only within
one guard; namespace/UID checks and fresh resourceVersion CAS still protect each
write. During the adopted pool's native replacement, pending Pods supply no
capacity and every owned Pod remains checked. At least the configured healthy
current-Pod floor must be available across zones; final GCP acceptance checks the
whole pool. `ha-frontend-readiness.json` records the join; `ha-timing.json` is
diagnostic only and does not change a deadline or release outcome. See the
[performance plan and evidence limits](rolling-update-performance-plan.md).

The [live execution concurrency setting](../deployment-status.md#live-published-execution-concurrency)
is scoped application data. Helm admission values and installation execution
profiles remain immutable **deployment defaults**; do not rewrite them or the
release fingerprint to make them equal a saved runtime override. Runtime capacity
guards sample the actual applied policy. They keep UID/incarnation, accepted-work,
physical capacity, CPU and connection-budget checks. The paired handoff artifact
records deployment defaults, observed limits and revision convergence separately.
Staging restoration must not import a production override as its own authority.
The [feature plan](../published-execution-concurrency-plan.md#7-release-once-then-use-the-live-control)
describes the focused exercise to include in the first approved staging release;
old metrics-only workers cannot establish live-setting support.

The opt-in `ha.executionPools.enabled` profile adds two stable execution slots.
For a settled predecessor with approved headroom, an equally sized candidate pool
serves while all predecessors withdraw and drain concurrently; candidates become
steady capacity and the previous slot settles at zero. A three-worker predecessor
therefore starts three replacements: six execution Pods coexist temporarily.
The existing seven-worker ceiling and database budget cover that case. If twice
the starting count exceeds the approved ceiling, planning stops before mutation
with the required capacity; it does not silently select a slower serial rollout.
Increase the reviewed worker/DB allowance before attempting that larger overlap.
Shared worker PVCs retain serial retirement. Both pools, including terminating Pods,
count against the same capacity/connection ceiling. Active-slot identity,
per-owner commands and scale-to-zero intent are journaled; uncertain writes are
observed rather than replayed. Existing unfinished serial operations are unchanged.
Production needs the exact new paired-layout observation. Parallel handoff also
needs its own transition certificate. An ordinary qualification using the serial
fallback authorizes serial retirement only, including at a two-worker production
floor. Older receipts without the layout observation cannot enable the paired
profile. The profile passed staging qualification `42486798934` and production
activation `42493190205` on November 8. That first transition included legacy HTTP
compatibility protection and old shutdown hooks; it does not establish the target
ordinary-update speedup. See the
[current measurements](rolling-update-performance-plan.md#current-activation-and-remaining-measurement)
before treating historical activation prerequisites as remaining work.

Focused paired qualification uses a three-worker starting baseline when the
approved execution ceiling is at least six. Bootstrap renders three workers.
That ceiling includes reviewed `ha.executionPools.maxSurgeReplicas`; the normal
worker maximum remains unchanged. A larger temporary ceiling is included in the
database/connection budget and bound into the full qualification configuration
and physical-pool evidence. It does not change the steady scaling policy digest.
For a one-time
increase, `production.executionPoolCapacity` explicitly carries the target surge
and connection allocation while preserving the observed production snapshot.
Prepare retained staging's PostgreSQL allowance before its qualification; setup
checks that preparation rather than resizing the database automatically. This
does not verify or change the shared production server's actual SQL limit.
Retained staging grows an idle two-worker active pool immediately before the
protected rollout window, with UID/resourceVersion/replica-count preconditions,
then waits for three owned ready Pods. A lost write acknowledgement is not
replayed; larger existing pools are never reduced to fit the test. The initial
capacity receipt must meet this baseline. Production's minimum and policy digest
are unchanged; final staging capacity can return to the normal two-worker floor.
Serial/full suites and smaller capacity envelopes retain their existing baseline.

The old execution pool's final scale intent is persisted before its last owner
checks. All original UIDs/incarnations must still report drained, and the
StatefulSet resourceVersion is refreshed after slow recording/capacity reads.
The scale remains conditional on its original UID and unchanged replica count;
unknown acknowledgements are observed without repeating the mutation.

Removal recovery rechecks the replacement's readiness after querying its process.
A replacement that becomes unready keeps recovery waiting with the startup fence
intact. Settling an issued removal still does not require CPU/demand metrics.

Reviewed private policies may opt into `preparation: "parallel-online"` for a
fresh online operation: baseline acceptance and the checkpoint overlap but both
finish before mutation. Failure invokes the bound `abort-preparation` acceptance
stage, requiring `observerStopped`, `acceptedWorkSettled` and `fixtureCleaned`
evidence. Maintenance, recovery and acceptance-only retain their original order.
The prepared private adapter overlaps independent final journeys and finishes
accepted long probes while short availability observation continues. Enabling
this policy requires its matching checksummed adapter, not the old bundle.

A reviewed policy can independently opt into `longProbeCutoff: "after-rollout"`.
The newer `after-routing` choice invokes the same bound stage once all original
workers/frontends have been replaced or withdrawn and final routing checks pass,
before settlement. It joins the acknowledged cutoff before proceeding; it never
cancels accepted requests or stops short availability observation. Older callers
without that callback retain the after-rollout barrier. An uncertain cutoff is
not repeated in the same invocation; recovery retains the original observer and
owned rollout journal. The choice does not bypass settlement or acceptance.

Backend/execution HA containers use a read-only preStop helper. Two matching
status reads must confirm the same explicitly withdrawn, fully drained operation
and process incarnation before the repeated sleep can be omitted. Inspection has
a bounded total deadline. Unavailable/legacy status, direct retirement without
withdrawal, a changed process, and missing helpers retain the full configured
delay. Web/proxy hooks and termination grace remain unchanged. Existing Pods
retain their original lifecycle command until replaced.

HTTP withdrawal uses `retirement-http-connections.ts` to close idle keep-alive
connections without truncating buffered responses. Node's native idle closer
checks `response.finished`, which becomes true at `end()` even if socket
backpressure leaves bytes unwritten. Calling it then can turn a published HTML
HTTP 200 into an incomplete response. Defer idle closure while an ended response
has not reached `writableFinished`; retry on response finish/close. Unfinished
accepted requests do not prevent other idle sockets from closing, and upgraded
WebSocket connections remain outside the idle closer. This adds no fixed shutdown
wait or application-request retry.

The local regression pauses a real 16 MiB HTTP response under Linux Node 24,
withdraws its owner, completes another response, and verifies the full byte count
and SHA-256. Separate coverage checks idle socket removal, accepted-work draining
and upgraded connection preservation. The self-hosted Playwright observation
`published-html-retirement.spec.ts` verifies complete published HTML in a browser
without a running installation. These are local regressions, not a replacement
for exact-image staging qualification.

Replacing an image does not repair the running predecessor. Paired execution
rollouts therefore probe each original Pod (with UID checks before and after)
for the compiled `retirement-http-connections.js` module and its exported
`createRetirementHttpConnections` function. Keep this module as the capability
marker in fixed API images. A missing module selects the legacy compatibility
handoff; malformed modules and failed probes stop preparation. Fixed Pods use
the ordinary fast path without a new delay or Service write.

For a legacy execution pool, the tooling first verifies candidate capacity and
checks the rendered configuration of running normal/bridge proxies, including
terminating proxies. Their `rivet_execution` upstream must have `keepalive 0`;
frontend keepalive remains supported. A UID/resourceVersion/selector-guarded
Service patch temporarily selects only the ready candidate slot. Before invoking
the old idle closer, it observes continuous exclusion of **all** old execution
UIDs and the candidate endpoint floor for 60 seconds of propagation plus the
supported 300-second response lifetime. A returning endpoint, missing candidate
capacity or uncertain routing read resets that interval within a bounded deadline.
No old Pod is deleted or admission-fenced during this compatibility interval.

The existing accepted-work/recording checks and ordinary post-withdrawal routing
checks still run. Only after the original pool is gone does a second guarded
patch restore the original Service selector. Both write intents live in the
owned execution-pool journal; recovery reads back committed writes without
replaying them and re-observes the interval before a remaining unsafe withdrawal.
It accepts only the exact journaled temporary selector, never general Service
drift. The compatibility path protects public execution/published-app traffic;
it does not change the singleton editor backend's interruption allowance.

Local coverage in `legacy-execution-http-handoff.test.mjs` includes lost write
acknowledgements, owner/selector/port changes, lease loss and routing flaps. Its
Linux Node regression reproduces truncation through a streaming loopback proxy,
then verifies a complete 16 MiB response and reuse of the same frontend connection
through the handoff. The full Helm simulator exercises selection and restoration
through the maintained rollout entry point. Virtual time checks the full policy
interval without adding a six-minute sleep to local tests; this is not GKE
propagation qualification. These tooling-only changes can reuse verified
application Build `42392213047`; they still need their own published/qualified
tooling before cloud use.

With `after-rollout`, immediately after the owned rollout finishes, the workflow invokes the bound
`long-probe-cutoff` acceptance stage before autoscaler verification or final
journeys. Its `rivet-deployment-observer-cutoff` receipt must prove
`longProbeAdmissionClosed` with private evidence. The matching adapter persists a
binding-checked `stop-long` marker; it does not request final observer shutdown.
Before preparation reports the observer ready, its first three long requests must
be dispatched after the existing connection setup. This prevents a fast rollout
from closing admission before its initial evidence cohort exists. Readiness
records `longCohortStarted`; it does not wait for those requests to finish.
Local readiness is published only after its private durable upload succeeds.
An upload still pending cannot release preparation. If this sequential opted-in
preparation later fails during backup, final safety checks or result saving,
before any infrastructure command starts, it uses the existing
`abort-preparation` stage to stop its acknowledged observer, settle accepted
requests and recordings, and remove only the owned fixture. This cleanup does
not qualify a rollout. An uncertain initial launch is preserved for inspection;
once infrastructure mutation may have started, automatic preparation cleanup
does not stop observation.
Already admitted 300-second requests finish, and short workflow/web checks remain
active through final acceptance. No extra long batch starts just to accompany
post-rollout reads. Existing full stress tests retain their disruption cohorts.

The cutoff is separate from `parallel-online` preparation and execution pools.
Use the successfully deployed backup and workload values unchanged. Repackage the
acceptance adapter, policy checksum and encoded installation payload together.
Publish the public workflow support and that exact private bundle before opting
in; the earlier live bundle does not implement the cutoff stage. An uncertain
cutoff acknowledgement stops verification without replaying deployment. Its
original request is accepted by `--acceptance-only --acceptance-request` to retain
the observer's original identity and window. Post-cutoff autoscaler failures and
uncertain result writes give that same bound recovery command. A completed
observer is revalidated, not restarted. Marker reads validate the full binding, and an existing matching
marker is observed without another write. Local packaged-observer tests cover
complete bodies, short-check continuation/failure, duplicate admission and marker
recovery. No GCP rollout is implied by these local checks.

Installation-owned adapter bundles need a cold entry-point check as well as
`node --check`: invoke their packaged request and observer modes with invalid
arguments and no production credentials, and require the owning adapter's
argument guard. An imported CLI's `import.meta.url` guard can become true after
bundling and accidentally start that CLI. Retain its module filename in the
guard; publish the corrected private bundle with a new checksum and immutable
installation generation. This does not require rebuilding unchanged Rivet images.
Use the checkout's Yarn Node entry point for local orchestration and its children;
raw Node does not load this repository's Plug'n'Play dependencies. Cold checks
must use the same launcher as the final command. Before copying private receipts,
check available space against their actual size. Keep verified original/private
cloud recovery artifacts when a redundant local copy fails; a local retention
failure is not a reason to replay an already-completed production update.
Published-workflow probes need the configured bearer key as well as any UI
cookie used for control-plane requests. Test the packaged observer's header
construction without real credentials. Pooled-connection reuse is an observation:
an idle socket closed by the load balancer may be replaced successfully. Keep
HTTP status, complete response-body, request-duration and recording checks; never
retry a failed workflow POST to make a probe pass.
Check the recovery client's PostgreSQL major against the live server before
creating an acceptance fixture. A successful schema check does not prove that
an older `pg_dump` can export a newer server. Pin the recovery tool image by
digest and test the actual snapshot/export/local-restore boundary. On Docker
Desktop, host networking is distinct from WSL loopback; a container health check
does not establish that a dump container can reach a WSL-local SQL proxy. Keep
that proxy on loopback and use a verified local client when running the operator
there. Keep private child failure diagnostics, excluding credential input.
Production observation must also distinguish the public edge from the GCP
load balancer. An existing edge timeout can reject five-minute responses before
any update. Keep public workflow/web availability probes; exercise the full
300-second response against the live, installation-verified Gateway address
using the original hostname and normal TLS verification. Record which route
each probe exercised; do not claim that this changes the public edge's timeout.
Write stop markers and terminal diagnostics locally before awaiting private
cloud persistence, so a slow upload cannot admit another long cohort or hide
accepted work. Readiness is the exception: its local publication follows durable
acknowledgement. A cloud failure still rejects acceptance, while local evidence
permits settlement and cleanup of only the owned fixture.
That local evidence survives an adapter failure only while the runner's files
remain available. The live observer directory is outside the deployment artifact
tree: archiving the latter does not preserve the observer's per-request event
log. Before resuming an operation on another runner, inspect its original
observer receipts and actual process disposition. A healthy backend and a
recoverable HA journal do not establish that an ended observer received complete
responses. Missing terminal evidence must remain an explicit failed/unconfirmed
acceptance boundary; never synthesize it from recordings or rerun the original
requests to make the gate pass.

Treat proxy/NEG health as one path, not as proof of every upstream path. In the
December 8 recovery investigation, public readiness was routed to execution
while the installation NetworkPolicy blocked the operation's temporary bridge
from API and web Pods. The policy admitted `instance=rivet`; the bridge correctly
retained its separate instance and operation labels. Original-proxy API/web
probes passed while matched bridge probes timed out. A same-host Gateway request
and the public request failed equally; changing request headers did not help.
Before public handoff, inventory the installed policies and verify required
API/auth, web, execution and debugger upstreams through the existing bridge-probe
route. A policy object being accepted by Kubernetes is not proof of enforcement
or connectivity.

For an already owned handoff, prefer a reviewed additive, operation-scoped
NetworkPolicy over changing baseline policy or bridge labels. Match its exact
namespace, release name, bridge instance, component and operation token; permit
only required destination Pods/ports. Record ownership, creation intent and UID,
reconcile an uncertain create, and retain that permission until bridge traffic
has drained. Preserve original inputs, journal/fence and application images.
This installation repair does not recreate a lost observer receipt or authorize
forward deployment. If the original caller proof is unavailable, report the
evidence gap and separately review pre-template restoration or any proposed
acceptance exception. The [current recovery plan](ci-scheduler-isolation-plan.md#r64-recovery-reassessment--confirmed-networkpolicy-boundary)
defines the sequence and required regression coverage; it is not an executed
recovery procedure or an existing CLI abort mode.
The December 8 operation-specific procedure is now prepared under
`artifacts/schema25-adapter-repair-47910709742-20261208/recovery/`; its
`OPERATOR-REVIEW.private.md` owns the frozen packet, local-test evidence and
proposed execution scope. It uses the unchanged lease/guard libraries and has
no deployment or source-template writer. Offline is the default; live read-only
admission and approved execution are separate modes. Each write rechecks the
exact approval window; all commands/requests share its remaining deadline.
The proposed restoration retains the original synthetic project/recordings and
unpublishes only that endpoint. It reobserves the complete protected handoff,
waits for active bridge requests and graceful resource/provider removal, and
removes the temporary access permission last. Preserve pre-existing idle
controllers even when their names contain `next`. Any missing ownership,
unknown write effect or expired window stops without automatic replay.
The outcome remains aborted and unqualified; local simulations do not establish
live GKE cleanup or recover the original caller's missing receipt. No production
execution of this packet is authorized merely by preparing or testing it.
The local reassessment now exercises the actual recovery orchestrator, scoped
wire and IO together through localhost Kubernetes HTTP. Do not replace this
with separate mocks that predeclare every adapter successful. Typed list
envelopes must be complete; selector drift cannot hide a still-owned Pod.
Recheck deletion ownership after recording intent and before dispatching the
UID/version-bound DELETE. All authorization timestamps are finite integers,
and expiry is rechecked after a pre-write read. Credential stdin is bounded too.
Completed recording metadata establishes terminal persisted recordings, not a
zero active-execution count. This recovery retains the project, recordings and
application/execution owners; it does not acquire a data-deletion writer barrier.
Its separate proxy-drain and resource-absence gates still apply. Public checks
validate the API payload and the existing web route's expected unauthenticated
status as well as HTTP/route markers. Preserve original errors when readback or
local evidence storage fails; never turn an absent patch target into a secondary
null-access error that hides the unknown write outcome.
The first live read-only admission exposed two further facts: Windows cannot
launch the SDK's `gcloud.cmd` through plain `execFileSync('gcloud', ...)`, and the
original synthetic project is already absent although its recordings survive.
The private runner now uses the installed native GKE credential plugin on Windows
and keeps the qualified provider elsewhere. Missing project metadata remains a
failed admission condition; it is not permission to fabricate a replacement,
unpublish another project or declare owned cleanup proven. An absent-fixture
recovery branch must be reviewed separately before the existing operation moves.
That branch is now prepared and locally tested for this exact operation. It
removes the unpublish operation and all application-write capabilities. A
parameterized read-only repeatable transaction, executed through the original
backend with before/after Pod identity checks, must find no original workflow,
reused path/endpoint, endpoint-index row or live web-app publication. Historical
publication versions may remain as recording evidence. Require fresh absence
before workload-changing writes and stop if anything reappears. Keep all
recordings, existing workload templates and the original recovery journal/fence.
The required local suite now includes real PostgreSQL and its exact serialized
reader, with server-enforced read-only behavior and verified fixture cleanup.
Its 90-second local supervision accommodates database startup/cleanup; the
production observation and recovery windows are unchanged. Local passage is
not live admission or permission to execute.
When the original proxy is still healthy, an explicitly authorized loopback-only
port-forward to its UID-verified Pod can inspect original recording metadata
before any policy or route change. Restrict the request to the original fixture,
preserve normal authentication, verify the Pod identity after the read and close
the owned tunnel. Recordings marked succeeded and a zero active-run sample are
separate evidence from downloaded artifacts, writer settlement and caller-side
response receipts. Do not equate them.
The shared operation runner requires a durable terminal checkpoint for a
successful return. An access-only pause must retain the original incomplete
journal; never mark it complete to make a supporting command return success.
The December 8 scoped repair followed that rule: it created only the extra
NetworkPolicy, left the original journal at `preflight`, and restored public
home/API and browser access. Keep the access policy until the owned bridge has
drained and been removed. Availability restoration does not supply missing
caller-response evidence or qualify the interrupted release.
The subsequent read-only recovery check decoded all 373 original synthetic
recordings and verified their complete stored input/output, exact byte counts,
publication identity and unique request IDs. Raw HTTP inputs are recorded with
type `any` before graph-input coercion; validate that representation against
the original route/graph instead of assuming the recorded type is the graph's
declared string type. This closes stored-recording integrity only; it cannot
reconstruct a terminated caller's missing response acknowledgement.
Private policy/adapters are materialized outside the checkout from a protected,
generation-pinned installation object on hosted CI. Private GCS keeps the
operation replay fence and journal after runner loss; the command durably saves
online recovery payloads before workload mutation. The staging actor receives
only its in-cluster identity and sanitized operation. See
[hosted CI installation](automated-runtime-qualification.md#hosted-ci-installation)
for exact federation, namespace permissions, evidence and revocation boundaries.

For the first protected transition, inspect the installed execution controller's
recovery behavior before creating a proxy handoff. Older controllers can close
an expired preflight without understanding its unfinished proxy state. Update
that controller first to the already-qualified candidate image, retaining its
existing configuration, and verify replacement readiness before continuing the
original handoff. Later ordinary releases already have this protection.
If a legacy controller has discarded an original handoff record, do not start
another rollout over its retained resources. Reconcile the exact durable
checkpoint, route, resource creation intents, journal UID and current completed
autoscaler sample. Any operator restoration must use the original token and
resourceVersion CAS, followed by the documented `--resume-ha` route; never infer
that an unknown route/resource mutation did not occur. The November 4 recovery
had no bridge creation intents or route switch, only a retained proxy HPA freeze.
Transient GCP observation failures may be retried as bounded reads while keeping
the original abort signal and deadline. Compute `getHealth` is a read-only POST;
workflow POSTs, private uploads, IAM updates and other writes are excluded.

The ordinary release gate is focused request continuity, including first adoption
with its temporary proxy handoff. Full autoscaler stress is a reviewed private
`qualificationSuite: "full"` selection for relevant changes, rather than a
prerequisite inherited by every release. Both paths require new exact-image
evidence and verified cleanup. A missing final exec status can be reconciled
from the exact registry's durable cleanup receipt after all phase writers close;
it never replays a command or supplies missing upgrade evidence.

Shared operation checkpoints separate durable journal CAS writes from the
`afterCheckpoint` observation barrier. Slow observations retain lease renewal
while blocking the next operation step; heartbeat writes skip that barrier.
Observation failure stops mutations after a confirmed write. Lost write
acknowledgements retain the existing exact-token recovery fence. The live
Kubernetes journal is authoritative for lease state; private artifacts capture
transition snapshots rather than every heartbeat.

Initial HA journal acquisition tolerates a completed autoscaler sample racing
the ownership CAS. Only the exact Kubernetes resourceVersion-conflict response
for that ConfigMap permits a fresh claim, with at most three writes within a
30-second admission window. Every attempt rechecks the original journal UID,
release/manifest/policy bindings, completed state, lack of pending autoscaler
work and settled sampling lease. A changed journal or competing release stops
admission. Creates, lost/malformed acknowledgements and later owned checkpoints
are never replayed. Local regressions cover the real initial-claim race and its
failure boundaries; they do not qualify a cloud rollout.

## Ordinary seven-pod qualification and headroom

The opt-in [bounded request-continuity profile](production-update-continuity.md)
extends only proxy lifetimes and protects the first transition with a temporary
ingress bridge. Its read-only preflight checks actual Compute drain, running
Nginx timeouts and exact network identities. It pauses proxy HPA scale-down before
warming the bridge and requires both quiet windows plus owned cleanup before
journal completion. Existing short-request evidence cannot authorize this profile.

See [automated qualification](automated-runtime-qualification.md) for Built,
Qualified and Deployed results. Qualification-only mode does not start deployment;
the production action retains live backup/identity checks. The maintained reusable fixture
and independent expiry janitor are implemented locally; their infrastructure,
runner/IAM installation and first approved provider run remain activation gates.
Local command tests are not GKE evidence and cannot activate cloud access.

Ordinary compatible releases use the existing installation-owned online recovery
adapter, with no separate manual backup audit or frozen database export. Schema
incompatibility/destructive migration keeps the explicit maintenance procedure
and consistent backup. Acceptance failure preserves serving owners and private
receipts; recover the exact operation or repair forward instead of retrying an
unknown update or automatically rolling back a potentially changed database.

The default local runtime qualification is an installed-to-candidate upgrade of
the compact singleton seven-pod baseline, not a replay of historical topology
adoptions. See [runtime qualification](runtime-ha-qualification.md) for its
separate ordinary/adoption evidence contracts and exact local command.
Execution/proxy capacity already grown by the approved autoscalers is preserved
within the same policy bounds; it must not be manually reduced merely to satisfy
a seven-pod qualification. Focused qualification starts/ends at healthy capacity
within the approved policy bounds and records the actual per-role counts. It
does not wait for idle scale-down to return to exactly seven Pods. Fixed
singletons, all final Pod readiness/images, complete replacement and policy
ceilings still apply; full regression fixtures keep their fixed baseline.

After proxy replacement, Pod Ready may precede the next metrics-server CPU
sample. A new execution owner can similarly have no CPU sample yet; absence must
not be parsed as an invalid quantity or converted to zero. The rollout waits
read-only for a typed missing execution sample or missing/stale proxy sample,
bounded by the existing operation timeout, then repeats both execution
and proxy headroom checks. No owner is withdrawn on missing data. A persistent
metrics outage still blocks, and ownership/configuration changes or insufficient
measured capacity are not retryable observations. Execution snapshot ownership is
bound to the expected StatefulSet UID before sampling. This is not a retry of Helm,
scale, retirement, graph execution or any other modifying request.

The failed [November 5 staging attempt](https://github.com/valerypopoff/rivet2.0/actions/runs/41986002747)
also exposed a temporary metrics-service gap: audit evidence showed the managed
metrics-server controller deleting its APIService registration and recreating it
about 80 seconds later. The actor's Pod-metrics route/version and read permissions
matched the expected API. The later successful operator probe alone did not prove
that; the retained controller audit events supplied the missing evidence.

Execution and proxy headroom classify canonical kubectl API Status failures on
their read-only inventory/metrics calls. Throttling and recognized temporary server
errors become pending observations; `NotFound` is eligible only on the expected
namespace's `metrics.k8s.io/v1beta1` Pod-list GET. Paired-pool owner reads use the
same classification; an absent inactive controller retains its existing semantics,
while an absent active controller still fails. The existing wait reobserves the
whole snapshot, including ownership, serving readiness and fresh CPU/admission
data, for at most five minutes within the original caller deadline. Started sibling reads settle
before a recheck; no cached or zero-valued replacement for unavailable CPU is used.
There is no new retry loop or independent timeout.
The detached autoscaler bundle explicitly permits this shared concurrency helper;
its packaging guard still excludes deployment and qualification implementations.

Missing workloads, authorization failures, unclassified errors, malformed JSON or
CPU values, cancellation and changed ownership remain failures. A persistent
metrics-service failure exhausts the same deadline and retains the native command
error as its private cause. Capacity decisions and owner withdrawal still require
valid current observations; this does not retry deployment or graph writes.

The same read-error classification is used inside the existing template-readiness,
owner-readiness/removal, endpoint-withdrawal and final-settlement polls. Their
deadlines are never restarted. A failed inventory read resets settlement's stable
window; a routing-read gap resets the full continuous propagation observation.
Known ownership failures take priority over later reads, and lease loss still
stops readiness immediately. The source gate includes final-settlement regressions.

The regional Compute observer also tolerates brief 429/500/502/503/504 responses
while listing backends or invoking read-only `getHealth`. Each request permits at
most three attempts inside its original 15-second budget. Authorization errors,
malformed results, foreign NEGs and unhealthy/missing endpoints retain their
existing failure/pending semantics. This retry does not cover cloud mutations.

These are observation repairs, not additional release stages. Exact-image/source
binding, the recovery checkpoint, public availability and complete responses,
accepted-work settlement, recordings, serving floors, drain time and verified
cleanup remain required. Optional stress/eviction tests stay separate from the
focused ordinary rollout. No access, resource reservation, certificate or private
installation setting changes are implied by this local repair.

`ha-rollout-headroom.test.mjs` covers delayed scrape recovery, permanent absence,
temporary/persistent API failures, authorization rejection, sibling-read settlement,
the native command-error boundary, identity change and real overload; the ordinary
qualification tests additionally cover HPA-grown capacity, exact-image readiness,
HTTP502, interrupted windows, recording durability and storage identity.
Unit/HTTP/Helm checks are distinct from
the actual local cluster result, and neither is provider qualification.

Proxy surge limits count only non-terminating Pods. Kubernetes may keep old Pods
draining beyond `replicas + maxSurge`, so four desired Pods, one surge and one
terminating predecessor is a valid intermediate state. See the
[Deployment rollout semantics](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#updating-a-deployment).
Terminating Pods contribute no serving capacity, but their measured CPU demand
and ownership checks remain included. An already-terminating Pod may finish
between the sample and confirmation reads; its sampled demand stays included
conservatively. A serving Pod disappearing, losing readiness or starting
termination still invalidates the observation, as do new unmeasured owners.
Fresh CPU samples, the full ready baseline, zero unavailable Pods, request
completion and the 300-second protection checks remain required. Local regressions
cover the six-Pod overlap and completed draining Pods without starting a cloud test.

CPU sampling treats a terminating Pod as finished once every regular container,
restartable init sidecar and ephemeral debug container reports `Terminated`, even
if its Pod phase has not caught up. Such a Pod cannot contribute serving capacity
or CPU demand and needs no further scrape. Live or unknown container states still
require fresh metrics. See [container states](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-states).

Focused test admission also counts only non-terminating proxies for its starting
pool. Earlier HPA draining does not invalidate a healthy two-to-four-Pod baseline
or count as observed termination by the new update. Final acceptance still
requires all proxies settled, current-image and healthy, with completed protected
responses and exact recordings; no final draining Pod is ignored.

## Latest-debugger qualification compatibility

The editor-retirement fixture negotiates the observed latest-debugger handshake
before dispatching controls. Protocol 2 uses an immutable root/project/channel/
owner/incarnation target and waits for the exact command acknowledgement; a
rejected, unknown or missing acknowledgement never authorizes a retry or a legacy
fallback. Only an explicitly advertised protocol-1 predecessor uses legacy
pause/resume. Ordinary editor executor request IDs remain separate.

`fixtures/ha-latest-controls.mjs` is self-contained: `HaReleaseProbes.startEditor`
passes its exact bytes as a data-module argument alongside the stdin probe, so
both predecessor and candidate images run the reviewed client without depending
on new package exports. Scoped events from a concurrent root cannot satisfy its
pause/completion proof.

Mixed v1/v2 replicas retain authenticated, **default-only observation**. The v2
writer filters both live and replayed history before sending it to an old peer;
named-channel data never reaches that peer. A legacy stream's root start supplies
its root project identity, while the authenticated peer/event identity supplies
owner/incarnation. Unattributed or contradictory legacy events are omitted with a
history diagnostic, not assigned to the previous root. This provenance cache is
bounded across the relay and disposed with it.

Legacy owners are never advertised as scoped-control capable. Legacy incoming
peer commands are consumed without execution/forwarding; v2 commands targeting
legacy owners are rejected without downgrade or retry. Named observations and
cross-owner controls still require v2. Legacy observations do not invent private
prompt handles or physical-settlement notifications.

The retirement probe therefore controls a run through a second, direct owner
socket using that owner's verified protocol, while the neighbor must observe the
same event ID, pause, completion and bundle ancestry. This preserves the mesh
proof, exactly-one pause/completion, accepted editor drain and no-abort checks
without requiring an unsafe cross-version control broadcast. Local mixed-peer
and browser regressions are not a completed release-image or GKE qualification;
the exact predecessor/candidate image gate must still pass before promotion.

## Rolling database compatibility contract

Local commit-preparation checkpoint (2026-10-28): the broad tooling matrix passed
692 tests with three optional checks skipped; the Linux process-identity check
then ran separately in a cached, network-disabled container and passed without a
skip. The focused API/schema/Helm contracts passed 107 tests, and both the Debug
node and qualification-browser fixtures passed headlessly. Earlier same-checkout
PostgreSQL checks verified the real 17 → 18 migration and mixed repository
read/write probes using source overlays. These are local results, not exact
release-image or GKE certificates, and this checkpoint neither enables overlap
nor authorizes cloud resources or production changes.

Ordinary Helm upgrades select `RIVET_MANAGED_SCHEMA_MIGRATION_POLICY=rolling`
on the migration command **after** Vault loading. New installations and the
fenced `maintenanceValidation` phase select `maintenance`. A dotenv value cannot
override this choice. Serving pods remain verify-only; this is not permission
to run migrations from multiple application replicas.

Rolling migrations require explicit `rollingSafe: true` on **every pending**
migration. Only migration 18 currently has that review. Missing metadata fails
closed; a compatible reader floor or additive-looking SQL is not sufficient.
Historical SQL/checksums remain unchanged. Rolling transactions use 1000ms
`lock_timeout` and 5000ms `statement_timeout`, with no internal lock retry and
zero Job backoff. Fenced maintenance retains 30s/5min and its existing bounded
retry behavior. These are statement/lock bounds, **not a zero-latency promise**:
even queued expand DDL can briefly block queries. Contention fails the upgrade
before application replacement; do not loosen limits automatically to make it pass.

Schema-changing rolling release certificates require `ha.schemaCompatibility`
bound to the exact predecessor/candidate API images and schema versions. The gate
does more than launch the old schema verifier: two digest-pinned image workers
use their **own** recording insertion/listing repositories against the expanded
database. Two synchronized write/cross-read rounds verify that old writes remain
readable, new nonzero costs survive, and old code reads new rows. A candidate-only
private-schema probe demonstrates a queued ACCESS EXCLUSIVE DDL lock timing out,
queued reads recovering, and the same migration preserving rows after contention
ends. A 10,001-row fixture also verifies that the expand retains the table's
physical file identity rather than rewriting retained rows. UUID-specific fixture objects are created once, never retried after an
uncertain acknowledgement, and belong to the existing isolated namespace cleanup.
No production contents or model calls are involved.
The gate binds each observed Job UID across completion, then checks a complete
single-Pod inventory, exact Job ownership, terminal success and the Pod's actual
digest-pinned image after admission. A changed Job/image cannot be certified
merely because its log contains the expected schema version. Probe code ConfigMaps
are immutable. Both accepted worker observations settle before a failed attempt
returns, and a new attempt clears prior in-memory success evidence. This does
not authorize deletion of a still-active or uncertain worker: normal isolated
inventory/settlement rules remain mandatory. The lock probe returns every leased
connection even if acquiring a later lease fails; failed rollback connections
are discarded rather than returned as healthy.
Receipt logs are fetched from the validated Pod, not reselected through its Job
name. Pod/Job UIDs are checked again after log capture, and the immutable code
ConfigMap UID is checked across the complete window. Probe command, arguments,
environment and code-volume/mount identity must also match the requested worker;
an unchanged image alone does not prove the intended test ran. Local and Kubernetes
runners use one per-worker receipt validator for role, schema, run ID, completed
rounds and the candidate's lock proof. During lock contention, both DDL and reader
rejections are observed immediately, even if the reader connection fails first;
leases are released only after the accepted queries settle.

The reviewed behavioral matrix covers **17 → 18** (recording metadata),
**18 → 19** (nullable revision reference summaries) and **19 → 20** (durable
recording evidence), **20 → 21** (resource history), **21 → 22** (captured
endpoint releases), and **23 → 24** (workflow events). The revision-summary expansion additionally uses both
image-owned revision writers and cross-reads, confirms NULL summaries from the
predecessor and indexed summaries from the candidate, and tests contended DDL on
`workflow_revisions`. The evidence expansion retains the ordinary recording and
revision write formats and tests bounded deletion-trigger installation while a
recording writer holds its lock. New evidence admission stays off until all
serving and maintenance/GC owners have been updated. The matrix does not certify arbitrary changes to projects,
publication, schedules or third-party SQL. Future expands must extend the matrix
with their affected repositories and data, then receive their own exact-image
qualification. New certificate creation and rolling admission reject missing,
partial or image-mismatched proof; historical manifests stay readable for lineage
and maintenance recovery. Unchanged-schema releases do not need another DB probe.

For future changes: first add backward-readable structures, retain the old write
representation while mixed versions serve, switch usage in a later compatible
release, and remove obsolete structures only after no supported reader/writer
needs them. A destructive rewrite or unproven representation change requires
maintenance, not `rollingSafe: true` merely to bypass that route.

Local verification: build the API, run `managed-workflow-schema-migrations.test.ts`,
then `yarn node deploy/studio-server/scripts/verify-managed-workflow-schema.mjs`.
The existing managed CI lane runs the real PostgreSQL migration/lock tests; no
new CI job or cloud rehearsal is added. To exercise the same workers locally,
set `RIVET_SCHEMA_PREDECESSOR_IMAGE` and `RIVET_SCHEMA_CANDIDATE_IMAGE` to cached
immutable image IDs (23 and 24 for the current expansion). The schema gate creates its own loopback-only DB
and internal network, runs both participants, and removes only those resources.
Optional `RIVET_SCHEMA_PREDECESSOR_MODULES`/`RIVET_SCHEMA_CANDIDATE_MODULES` mount
compiled diagnostic source trees; such a run is explicitly **not exact-release
image qualification**. The earlier 18 → 19 review used historical source
`f6dcd0ce9` and a compiled candidate this way, separately from the actual
PostgreSQL gate. Each new release requires its own exact-image proof.

The 23 → 24 probe uses the candidate's actual event store while both versions
write and read ordinary recordings. Its separate DDL case blocks creation of
the new event table, requires the unchanged one-second lock timeout, and proves
that existing-table reads/writes remain available. After the blocker is gone,
the same DDL succeeds. The compiled PostgreSQL CI gate also upgrades a populated
schema-23 database owned by a non-superuser: a deliberate mid-migration failure
leaves no partial table or ledger entry, retry/concurrent startup applies the
migration once, and existing projects, publications, recordings and encrypted
settings remain unchanged. This is local source/compiled verification; the
guarded staging release must still certify the actual immutable image pair.

Customer execution continuity and developer editing remain separate contracts.
These DB checks neither enable `singleton-overlap` nor qualify its placement,
exclusive housekeeping or editor-session behavior on GKE. See
[developer backend overlap](../developer-backend-overlap.md) for the still-required
provider qualification, resource budget and approved bridge/adoption procedure.

## Schema 23 shared recording snapshots

Use the maintenance cutover to upgrade a schema 22 installation. It
temporarily stops the editor and published endpoints, verifies the frozen
database and object-storage recovery checkpoint, and fences older readers
before installing schema 23. Ordinary rolling migration and forward rollback
to schema 22 fail the compatibility checks. The SQL migration creates the
snapshot and compaction tables without scanning saved recording blobs.
Use the maintenance staging rehearsal for this image pair. Ordinary
runtime qualification requires a compatible predecessor.

After the schema 23 release opens admission, managed durable recordings
share snapshots by default without activation settings. The current server
keeps legacy recordings readable but does not convert them in the background.
An older installation can use the separate, bounded source-checkout operator
tool; it is not shipped in serving images. Normal maintenance still performs
recording retention, recovery and reference-checked snapshot cleanup.
[Snapshot sharing and recovery](../recording-snapshot-sharing-plan.md#rollout-and-restore)

## Schema 18 recording cost metadata

Schema 18 adds nullable `workflow_recordings.cost_json` for root-run AI estimates.
It does not rewrite historical recordings, project formats or published revisions;
historical null values mean unknown, not zero. The migration is additive to
schema 17 and the rollback-compatible floor remains 17, subject to the normal
exact-image compatibility checks. A schema-18 binary must not serve against an
unmigrated database because its recording queries require the new column.

The checked-in Helm defaults must use the exact current schema (20), not the
rollback floor (17), for both serving bounds. A release operation may widen the
reader window only through the existing verified rollback procedure. Rollback
values must not confuse a release's predecessor-compatibility floor with
the schema its own queries require: the restored image's version is the lower
reader bound and the already-migrated version is the upper bound. Chart
rendering contracts compare migration commands with the API's current schema
constant. Predecessor tests derive their newer-than-candidate rejection case from
that constant; the disposable folder-repair gate still starts at schema 16 and
asserts every forward migration, including 17's repair, 18's recording metadata
and 19's nullable reference summaries and 20's durable recording evidence.

Schema 20 adds [durable recording evidence](../recording-durability.md). New managed
installations enable it by default. Set `RIVET_RECORDING_DURABILITY_ENABLED=false`
explicitly during an upgrade until all serving replicas and the maintenance/GC
owner understand pending artifact references. Disabling new admission does not
disable finalization or recovery of
already accepted work. Drain those handoffs before rolling the GC owner back.

Schema 19 adds nullable `workflow_revisions.reference_summary` for
[fast incoming graph-reference checks](../graph-reference-check-plan.md). New
revisions attach it in the same SQL insert; old writers remain valid with NULL.
The migration performs no object downloads or backfill. Missing active summaries
produce a bounded partial review until the separately approved operator command
repairs coverage. This does not alter revision blobs or publication pointers.

Use the existing approved migration/deployment route: certify recovery backups,
run the single migration owner, then start compatible serving images. Do not
manually add the column, bypass predecessor verification or infer provider/GKE
qualification from local tests. Below schema 17, the existing maintenance adoption
requirements described next still apply. See
[cost accounting](../recording-search-performance.md#cost-accounting-ownership-and-extension-contract)
for coverage, retention and verification details. Implementation tests do not
authorize production deployment.

## Schema 17 folder-parent repair

Schema 17 fixes managed folder moves and transactionally repairs inconsistent
folder parents from validated canonical paths. The move function's exact verified
body changes, so the release contract's minimum rollback-compatible schema is 17.
Older schema-16 images cannot verify/restart after this migration. Do not widen
their compatibility window or use automatic image rollback to bypass this gate.
The Kubernetes release gate reads the exact predecessor image and schema version
from the candidate's release lineage. If that version is below the rollback
floor, it records the predecessor as incompatible instead of demanding a
successful old-image verification. This does not certify rollback or prove the
maintenance cutover in a provider environment. Compatible predecessors still
must pass the old-image verification; missing or invalid predecessor metadata
fails configuration rather than silently assuming incompatibility.
The gate's JavaScript configuration and its adjacent TypeScript declaration
must both describe the predecessor schema version. Run `yarn studio-server:build`
as well as the focused release-gate tests: the test runner alone does not
type-check that declaration.
The command fixture's private file lock allows at most 100 ms for Windows
delete-pending handles to disappear between open and stat. Persistent permission
failure retains its original error; the fixture never steals a lock. This retry
is test-only and does not replay an uncertain deployment command.
When the predecessor is below that floor, the HA gate tests the candidate
against itself and records bootstrap evidence, not a mixed-version certificate.
That evidence cannot authorize a rolling upgrade from the old installation;
the maintenance cutover remains necessary.
Parallel release qualification keeps upgrade and both recovery windows separate;
promotion requires their exact-run evidence assembly as described in
[GitHub Actions performance](../ci-performance.md#parallel-ha-image-qualification).
Schema 17 also adds immutable internal folder identities and the
bounded namespace-mutation receipt table. Its DDL runs before parent repair to
avoid altering a table with pending deferred trigger events. These are internal
authoring fields, not changes to project or portable bundle formats; see the
[namespace mutation contract](../project-bundles.md#namespace-mutation-contract-unreleased-schema-17).

Adopting this version from schema 16 requires the supported maintenance upgrade:
record the exact installation/release identities, take and verify the ordinary
recovery backup, settle existing work under the approved interruption policy,
then let the single migration owner apply the forward migration before candidate
serving workloads start. If path validation fails, the transaction rolls back
without repairing or replacing anything; investigate the reported topology before
retrying. Do not delete ambiguous folders or recreate missing parents automatically.
Existing backups remain recovery evidence, not permission to overwrite production.

For a blocked path preflight, use this read-only query against the verified Rivet
database to identify the rows requiring review. It mirrors the migration's path
checks; the stored parent is diagnostic only and is never the source of repair.

```sql
WITH paths AS (
  SELECT relative_path, parent_relative_path,
    CASE WHEN position('/' in relative_path) = 0 THEN ''
      ELSE regexp_replace(relative_path, '/[^/]+$', '') END AS expected_parent
  FROM workflow_folders
)
SELECT paths.* FROM paths
LEFT JOIN workflow_folders parent ON parent.relative_path = paths.expected_parent
WHERE paths.relative_path = ''
  OR paths.relative_path ~ '(^/|/$|//|(^|/)[.]{1,2}(/|$)|[[:cntrl:]])'
  OR strpos(paths.relative_path, chr(92)) > 0
  OR (paths.expected_parent <> '' AND parent.relative_path IS NULL)
ORDER BY paths.relative_path;
```

The regression gate proves fresh install and 16-to-17 repair on a disposable local
PostgreSQL database, including preservation of unrelated shared-database tables.
It does not authorize a production migration, GCP change or deployment.

`--timeout` accepts positive whole seconds, minutes or hours (for example `15m`).
Conversion and validation happen before input files or manifests are read. Zero,
malformed or oversized durations are rejected; milliseconds must fit Node's
2,147,483,647 ms timer limit. Backup and shutdown helpers enforce the same limit
for direct callers, before spawning or creating recovery files, so timer overflow
cannot turn a long deadline into an immediate backup termination.
This is a timeout for individual Helm/wait/adapter phases, not a wall-clock cap
for the complete upgrade. Long accepted work may extend the operation; reaching
a deadline preserves that work and reports the exact recovery operation.

## Recovering an inherited execution startup fence

`repair-execution-startup-fence.mjs` is a deliberately narrow **operator** tool,
not a release command, automatic deployment step or authorization to mutate a
live installation. Use separate approval for production apply. Never replace
the running controller image or erase its unfinished journal to bypass release
and policy binding.

The eligible legacy shape is phase `fencing`, an exact live target UID and serving
incarnation with no retirement already active, a template naming that target,
and a pod annotation naming a different ordinal of the same StatefulSet. An
expired controller lease is required for apply; a valid lease is never stolen.
Namespace UID, autoscaler Deployment UID/image/config, manifest, policy, workload,
pod and operation identities are rechecked. Unknown/divergent state fails closed.
The operator also rechecks matching execution-peer UIDs and status-only process
responses: at least two Ready serving peers are required, and a conflicting
retirement or changing peer blocks the repair.
Peer verification runs under the acquired lease immediately before a metadata
write; the lease is checked after all potentially slow inspection and renewed
by CAS before PATCH. Confirmation-only journal writes do not repeat the full
peer scan. A slow inspection that outlives the lease fails closed.
Plan expiry is also rechecked after initial installation inspection, before
acquiring a journal lease; inspection cannot turn expired approval into a write.

First create a private, read-only plan (15-minute validity):

```powershell
node deploy/studio-server/scripts/repair-execution-startup-fence.mjs --context <exact-context> --namespace <namespace> --namespace-uid <verified-uid> --release <release> --controller <exact-autoscaler-deployment> --output <private-plan.json>
```

An optional `--kubeconfig <path>` uses an existing configuration; the tool never
switches the current context. Verify the printed plan digest and private plan
against the installation and obtain approval before running:

```powershell
node deploy/studio-server/scripts/repair-execution-startup-fence.mjs --context <same-context> --apply <private-plan.json> --confirm <sha256:printed-plan-digest> --output <new-private-receipt.json>
```

Both files use exclusive creation and mode 0600; use an OS-private directory on
Windows as well. Do not upload, commit or print plans: they include operation
identity. Apply acquires the existing journal by CAS, writes an additive
`fenceRepair` intent, and changes only the exact pod annotation using UID and
resourceVersion checks. Other annotations, token, phase, original image and
policy remain intact. The transport refuses template patching, scaling,
deletion and any exec except the read-only retirement-status command. A lost
reply is observed under the same plan/intent; it does not authorize another
retirement or removal. Foreign/uncertain journal writes retain fencing rather
than being overwritten during cleanup. A fresh output path is required on each
invocation. If an attempt loses its receipt, preserve all files, inspect the
existing intent and lease, and reuse the exact unexpired plan only after its
identity checks pass. Never clear the journal to retry.

If that plan expired while an intent remains, rerun the same **read-only** plan
command into a fresh private file. This is an explicit renewal, not an automatic
extension: the new 15-minute plan names the previous intent digest in `supersedes`
and requires fresh approval of its own digest. Target, operation token, policy
and original annotation must still match. Apply CAS-replaces only that exact
intent digest, retains any confirmed metadata and records `previousPlanDigest`;
keep older private plans as the historical chain. A changed or missing intent
cannot be adopted by a renewal. Already observed metadata is never rewritten.
Apply rejects installation overrides; its identity comes exclusively from the
approved plan (plus the explicitly matching context).

If recovery and lease release both fail, the error retains both causes; release
failure does not hide the original failure or permit overwriting uncertain state.

`metadata-confirmed` means the annotations/generation were observed, **not**
that retirement or scale-down finished. The original controller resumes its
normal routing withdrawal and accepted-work/recording drain after lease release.
Observe its journal and logs until completion, check readiness and the retained
claim/storage identities, and let demand determine replica count. Long or paused
runs may legitimately prevent return to the minimum. Do not force that return.
If the old operation advanced, another identity appeared, or the plan expired,
inspect before preparing a new action; the helper has no broad fallback.

After the original operation settles, use the normal corrected-image release
path with backup, exact release evidence and application acceptance. The code
repair and a passing local test suite are not a GKE certificate or a new staging
waiver. This procedure does not enable backend overlap or change DB capacity.

## Rolling versus maintenance

### Replacement readiness without warmup Jobs

The shared HA rolling runner no longer creates synthetic scheduler/image-warmup
Jobs. They ran an exit-only command, released their temporary reservations before
replacement and could warm a different node from the eventual application Pod.
They did not prove that the replacement application would start successfully.
They also added admission, placement, ownership and cleanup failure modes.

In the November 2 staging attempt, Autopilot raised a serial backend warmup
Job's requests from 10m CPU/16Mi memory to 50m CPU/52Mi memory. The configuration
guard rejected that amount change, and the probe could not fit on its pinned
original backend node. This blocked the update before application retirement.
[Autopilot can raise requests to its minimums](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/autopilot-resource-requests).
Increasing the probe's minimum or accepting arbitrary admission mutations would
retain an unnecessary parallel readiness mechanism.

Normal updates use the application Pods themselves:

- Frontend Deployments keep zero unavailable Pods and bounded surge, with actual
  readiness and regional proxy endpoint health. Kubernetes
  [rolling updates](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment)
  manage the replacement Pods.
- Replicated owners wait for the candidate to become ready and appear on the
  required Services before retiring an original owner, within the approved
  replica ceiling. Execution retirement requires two other routed, serving
  owners and fresh measured headroom even at the replica ceiling.
- Routing withdrawal, accepted-work drain, conditional Pod deletion and
  current-image/revision readiness remain serial. A pending or image-pull-failing
  surge leaves the original workers serving and retains exact-token recovery.
- Singleton backend and maintenance owners retain their serial ownership rules.
  Removing image warming does not make those singletons uninterrupted; developer
  backend continuity still uses the separately approved
  [overlap procedure](../developer-backend-overlap.md).

The temporary first-adoption proxy bridge and its draining windows are unchanged.
Image pulls run as part of actual Pod startup under the existing rollout timeout.
No optional warmup mode, additional controller or replacement cloud test is added.

Older journals can still contain a `preparation` receipt. The compatibility fence
requires complete or cleaned-failed state and recorded absence for every created
Job. Unresolved legacy cleanup blocks recovery before writes; use the original
tooling and inspected cleanup rather than forgetting the Jobs or replaying their
creation/deletion. New operations create no warmup receipts.

Local regressions exercise the actual deployment command with Job creation
unsupported, an unready candidate surge retaining original workers, settled and
unsettled legacy journals, measured headroom and existing drain/recovery behavior.
These checks do not constitute GKE qualification.

Ordinary rolling upgrades retain exact installed-predecessor qualification.
`release-manifest:production` is a publication pointer, **not a record of what a
particular cluster has installed**. Publishing B and then C does not qualify an
installation of A for an A-to-C rolling upgrade. Obtain that exact qualification,
or explicitly approve the maintenance path below. Do not rewrite lineage or
attach another source's proof to a manifest.

During a rolling operation, the owned journal serializes replica changes. Fresh
execution slot/CPU and proxy CPU measurements must show adequate headroom before
template freeze and each retirement. Metrics/ownership failures are not zero
load. Check surviving owners and their Service endpoints after withdrawal and
again before deletion or scale-down. Confirm the departing process still reports
the original drained operation. Pod deletion uses both UID and resourceVersion.
For older execution images, recheck live candidate labels and readiness against
the proposed Service selector after the connection-reference wait and before
narrowing the selector. Paired execution capacity counts candidate workers
that are ready and routed. A changing non-terminating proxy Pod inventory
invalidates the sample rather than counting an unmeasured new owner as spare
capacity; an already-terminating Pod may finish with its measured demand retained.
Execution checks also reconfirm the entire Pod inventory and StatefulSet after
sequential process/CPU sampling. A previously sampled Pod that loses readiness,
changes UID or owner, or a changed replica count/startup fence invalidates the
observation. Metrics must still be fresh after this final confirmation.
With the execution controller enabled, the journal binds a `cooperativeScaling`
capability to the exact workload UID, image and policy. The controller stays
running and can increase replicas during a live or paused upgrade. It does not
claim or replace the deployment journal, retire pods, remove fences or scale
down. Both writers use UID/current-replica/resourceVersion preconditions, and
both changes are monotonic growth. The upgrader replaces only the original
execution ordinals and leaves surge/grown capacity for the controller to retire
after journal completion. Recovery accepts growth within the bound maximum,
while retaining the original replacement inventory. At the approved maximum,
retirement waits for sufficient measured capacity instead of exceeding the cap.
Cooperative execution requires an approved maximum of at least three owners.
Execution rollout inventory accepts the existing autoscaler ceiling of 100
owners, rather than rejecting a valid installation once growth exceeds 32.
Other owner tiers retain their 32-owner bound. This does not increase any
installation's configured maximum or waive provider/policy qualification, quota,
metrics, headroom or drain requirements.
The installed version is checked again under upgrade ownership after preparation.
A failed, untouched preflight is closed as aborted before any template command,
releasing ordinary scaling. A controller with this protocol can also CAS-close
an expired untouched preflight for its exact installed image/manifest; it never
abandons a templates/owners phase or a retirement. Initial adoption from an older
controller needs that controller replaced before this automatic recovery exists.

Proxy HPA also remains active with `scaleDown.selectPolicy=Disabled` during the
roll. Final values must restore its ordinary downscale policy. Developer tiers
remain fixed. Non-controller execution profiles retain the earlier frozen
execution policy.
Missing metrics still block capacity decisions; quotas, provisioning delay and
the approved maximum still limit burst handling. See [autoscaling](../runtime-autoscaling.md).

An unchanged HA StatefulSet whose original owners are all current-revision,
current-image, Ready and serving no longer needs a temporary surge. Same-image
configuration changes still require replacement. Recovery never skips a surge
whose earlier scale or retirement may have committed.

## Installation policy and one deployment workflow

### Mandatory shared safety boundary

`lib/deployment-safety.mjs` is the single preparation/identity boundary for the
production command. The workflow creates its immutable contract only after
verified preparation; rolling, maintenance and topology strategies and their
Kubernetes adapters require that contract before their first cluster read.
An omitted object, a plain object with similar methods, a contract for another
mode, namespace or candidate, or a receipt from another preparation attempt is
rejected. Critical baseline/checkpoint hooks no longer have no-op defaults in
these production strategies.

The contract owns installation/policy/input binding, verified online recovery,
quiesced-checkpoint readiness, journal recovery identity and the owned baseline
check. Strategies keep the rules that genuinely differ: rolling retirement and
surge, maintenance quiescence/validation, and same-image storage-owner transfer.
Their existing CAS journal formats remain in place; the shared operation runner
owns lease heartbeats and checkpoint serialization. The safety contract checks
the runner/lease before invoking a baseline or recovery-capture operation.
Topology settlement stays under that lease too. Unlike an image upgrade, a
same-image ownership transfer intentionally leaves execution Pods on their
original revision (the template's control-mode setting can change). Its journal
pins the exact execution controller UID, replica count, source revision and all
original Pod UIDs. Settlement permits only those retained execution owners,
still Ready with candidate images, while requiring all replaced developer and
frontend owners to be current. A new execution UID/revision or changed capacity
blocks completion. Ordinary rolling/maintenance settlement has no such exception.
Verification-only can reuse that completed topology journal's retention binding
only for the exact namespace UID, candidate, original policy and input digest.
It still checks the recorded controller/Pod UIDs and revision; it does not create
a fresh allowance for old runtime revisions. This lets post-transfer acceptance
be retried without replacing runtime owners or reapplying Helm.
Maintenance cannot install templates until its owned quiesced capture verifies.
Every production strategy must return a fresh successful settlement receipt for
the same release/namespace before completing its journal; an omitted/no-op
settlement callback cannot silently mark the operation complete.
The shared contract also requires that callback at admission, before any
strategy/adapter cluster access; a missing callback must not be discovered only
after workloads have changed. Non-production fixture scopes retain their
explicit optional settlement behavior.
The online paths cannot acquire a prepared production contract without their
verified recovery report. Scope/mode and installation binding are recorded in
`deploymentSafety` in the existing journal; recovery must reproduce them exactly.
Completed historical journals can be replaced normally. An unfinished journal
from older tools must be recovered with its original tool/input version first;
it is never silently upgraded to a new safety contract.

Local tests, isolated rehearsals and first installation use explicitly named
non-production scopes, not fabricated production backup assertions. There is
no production CLI flag to select these scopes for an existing installation.
Release discovery uses `helm list --all` so a pending/uninstalling release is
not mistaken for a new installation. Legacy non-HA/direct installs retain
Helm's native release locking; they do not gain the HA strategies' CAS retirement
protocol or a zero-downtime claim. The same prepared backup/baseline contract
still gates their apply command. Verification-only mode cannot apply templates.
Direct and journaled paths use the same Helm upgrade argument builder, including
the migration-aware rule that only an explicit forward rollback is atomic.

### Shared operation lifecycle

`lib/deployment-operation.mjs` runs the journal lifecycle for rolling upgrades,
maintenance cutovers and same-image control-topology transfers. Strategies keep
their admission/inventory validation, rollout phases and failure policy; they do
not implement separate heartbeat queues or lease-release code.

The runner writes fresh ownership with the original token/protocol fields,
claims an explicitly validated expired recovery lease, serializes every phase
checkpoint with heartbeats, and fences further writes after an expired lease or
unconfirmed CAS. A checkpoint cannot replace the operation token or safety
binding. A lost initial ownership response reports its exact token and never
starts workload changes. There is no automatic write retry.

Completion stops new heartbeats and awaits any in-flight replacement before
writing `phase=complete`. Failure cleanup likewise waits for that queue. Failed
heartbeats fence cleanup as well as normal workload mutations. Only an exact,
still-owned **committed completion** can reconcile a lost completion response
within the same invocation; an older phase or changed identity cannot clear a
failed write. Maintenance never closes traffic after an acknowledged final
apply merely because completion observation failed. Other uncertain phases
remain for explicit recovery. Failure handlers retain both the original error
and a cleanup error rather than replacing the recovery reason.
The CLI applies the same rule to diagnostic export: a failed diagnostics write
cannot replace the original deployment failure, its recovery instructions or its
operation receipt. Both errors remain available; incomplete diagnostics do not
authorize replaying an uncertain command.

Lease release is a final best-effort, resourceVersion-bound write that leaves the
saved phase unchanged. An uncertain release is not retried blindly. No journal
schema migration is needed: HA/topology still use `protocol=1`, maintenance uses
`formatVersion=1`, and existing operation tokens, phases, inventory and policy
bindings remain authoritative. Strategies still validate recovered configuration
and never replay an uncertain migration/template command.

The continuous execution-autoscaler controller is not a deployment mode. Its
existing cooperative-growth and shared-journal exclusion rules are unchanged.
Maintenance takes its initial CAS version from the strategy's most recent
journal inspection, not the earlier release-preparation snapshot. An idle
autoscaler can legitimately update a completed journal during application
baseline checks. That completed foreign-kind record remains eligible only
after its identity/phase/lease checks pass; its current resourceVersion is
retained even though the maintenance strategy sees no unfinished cutover.
A newly busy autoscaler still blocks admission. A race after inspection still
fails CAS and is never automatically retried or treated as successful ownership.
The maintenance strategy may wait up to 30 seconds, using GET-only inspection,
for a completed autoscaler's sampling lease to be released. Every observation is
validated; an unfinished scaling/retirement operation still rejects admission.
Lease timeout never permits takeover. The approval deadline is checked again
before ownership, and there is no retry of a modifying request.
HA journal reads now use the same bounded-wait principle: a completed
autoscaler sampling lease can be observed for up to 30 seconds using GET only.
The next read must retain the journal UID, installation, manifest and policy
bindings; the latest resourceVersion remains the CAS precondition. Unfinished
scaling/retirement, identity changes, failed reads and an unreleased lease at
the deadline still block admission. The 2026-11-04 production preparation
reproduced the one-shot HA collision during a normal short sampling tick.
`release-operation-journal.test.mjs` covers that race and the refusal paths;
the combined HA/journal suite passes 88 tests locally. This repository fix is
uncommitted; the current exact-source production checkout uses a separately
validated local GET-only tool adapter for the same wait, without changing its
qualified scripts, images or deployment policy.
Legacy direct Helm installs also retain their existing native locking; this
runner does not invent a journal protocol or HA guarantees for that path.

Existing production installations now require `--deployment-policy <private.json>`.
This is an installation configuration, reviewed once and reused; changing its
bytes or values requires a new operation. It contains no blanket permission to
restore data or choose arbitrary production workflows. Local single-machine
and offline render paths retain their existing behavior.

Do not reuse `ha.rolloutResourceVersions` from saved Helm values as operator
configuration: those are transient CAS guards from a particular rollout. Fresh
deployments (including offline dry-runs) reject nonempty operator-supplied guards
before any cluster access. Remove them while preparing new reviewed inputs and
approval, not after admission. Read-only planning/acceptance and explicit-token
recovery preserve their original bytes; never edit a pending operation's bound
values to get past a conflict. A legacy paused operation may require a separately
approved, exact-UID/lease-bound refresh of its transient guards. This does not
authorize deleting guards blindly or replaying an uncertain Helm update.

HPA settlement supports clusters where `HPAGeneration` is not enabled: metadata
generation, status observed-generation and condition observed-generation can be
absent. Supplied epochs are validated and compared when available; exact HPA
UID/target/policy and `AbleToScale`/`ScalingActive` conditions remain mandatory.
An omitted optional epoch is not permission to ignore an unhealthy autoscaler.

```json
{
  "formatVersion": 1,
  "release": "rivet",
  "namespace": "rivet",
  "context": "explicit-reviewed-context",
  "namespaceUid": "exact-live-namespace-uid",
  "backup": { "script": "artifacts/<installation>/backup.mjs", "sha256": "sha256:<reviewed-script-digest>" },
  "acceptance": { "script": "artifacts/<installation>/acceptance.mjs", "sha256": "sha256:<reviewed-script-digest>" }
}
```

The ordered workflow is:

1. Check live installation identity and the installed-to-candidate version route.
2. Complete installed-state and local-readiness preflight, then run the approved
   application baseline (`stage=before`).
3. For ordinary rolling upgrades, capture and verify a fresh online recovery
   checkpoint. Every maintenance cutover takes a frozen checkpoint after
   quiescence instead; explicit maintenance plans retain their additional
   approval binding. Neither path restores production automatically.
4. Apply the owned upgrade, settle workloads and confirm controller activation.
5. Run approved application acceptance (`stage=after`), then report completion.

Adapters use the same bounded private Node process/request/receipt mechanism as
the frozen checkpoint. Every policy-adapter request/receipt binds requestId,
stage, operationId, release, namespace, context, namespaceUid,
installed/candidate manifest digests, valuesDigest and
operationPlanDigest (the policy checksum). Helpers/dependencies must be reviewed
and pinned too. There is no automatic retry of a workflow or uncertain write.

The backup adapter performs scoped **read-only production capture**, isolated
restore verification, object-version coverage and key recovery. Its receipt uses
`kind=rivet-recovery-checkpoint`, `consistency=online` and a valid local ISO
`capturedAt` between request start and verification, plus the four assertions and
four distinct checksummed artifacts described below. It must actually retain
recoverable bytes/versions; a bucket listing or unchecked dump is insufficient.
Size this against the actual reference inventory before starting observation.
Copying the complete historical object set on every ordinary update can exceed
an old adapter's download ceiling. The explicitly approved 2026-11-04 production
profile for an installation with effective seven-day soft delete retains exact generation/size/checksum
coverage and fresh bucket-protection evidence alongside the restored SQL dump
and encryption keys. It depends on source-bucket protection rather than an
independent object copy, and requires recovery to finish within six days. This
is an explicit recovery-policy change, not permission to assert coverage from a
listing alone. Record approval of that bounded recovery window before use;
verify the recovery operator's restore permissions and give CI only the bucket
metadata read permission it needs. Do not change source protection or grant CI
object writes implicitly.
For a cutover the policy adapter receives `consistency=quiesced`, its actual
cutover journal token/phase/live lease, and returns
`kind=rivet-frozen-recovery-checkpoint` with the same recovery assertions and
binding. It cannot run as a frozen checkpoint before all writers stop.
The explicit maintenance-plan adapter uses this same receipt verifier, including
exact release/namespace/context, consistency and a capture timestamp within the
current request window. Its request now explicitly declares `quiesced`; adapters
must echo those fields and provide `capturedAt`, rather than relying on a missing
consistency/timestamp being accepted. Wrong-installation, stale, missing or
future-dated captures never produce `verified.json`. Keep the reviewed private
adapter checksum in sync when updating an older adapter to this contract.

The acceptance adapter must exercise installation-approved, side-effect-free
fixtures: a workflow, a web app (including its expected assets/auth journey), and
Remote Debugger. It returns `formatVersion=1`, `kind=rivet-deployment-acceptance`,
`passed=true` and `checks.workflow`, `checks.webApp`, `checks.remoteDebugger`.
Each check needs `passed=true`, `observed=true`, and an `evidence` path to a
nonempty private file in its attempt directory. Actual assertions belong in the
reviewed adapter; a successful HTTP health probe alone is not these journeys.
The adapter owns credentials and approved fixture IDs; never place them in chat,
tracked policy examples or public logs. This code does not select customer
projects or install production fixtures implicitly.

`deployment-result.json` distinguishes preparation failure, incomplete deployment,
completed infrastructure with failed application acceptance, unconfirmed result
acknowledgement, and complete verified deployment. Application failure after
infrastructure completion leaves traffic/scaling active and never invokes image
or data rollback. Inspect the private receipt and repair the actual problem.
Autoscaler activation is a separate post-settlement verification phase: a failed
observation records `infrastructure-complete-activation-unverified`, not
`deployment-incomplete`. It never re-enters workload replacement. Use the
verification-only path below after resolving the actual observation/controller
problem. A lost final success-file acknowledgement records
`infrastructure-complete-evidence-unconfirmed` when possible and exits nonzero;
even if the disk also prevents that receipt, the error preserves the original
verification cause and states that infrastructure is already applied. Do not
repeat an upgrade merely because saving its result failed.
Its additive `outcome` fields independently describe infrastructure
(`not-started`, `in-progress`, `unconfirmed`, `applied`, `checking-existing`,
`verification-incomplete`, `existing-verified` or `not-changed`), autoscaling (`not-verified`,
`verified`, `not-configured` or `unconfirmed`) and application acceptance
(`not-verified`, `passed`, `failed` or `not-configured`). The completed strategy
journal's token/phase is included as `operation`, not mistaken for application
acceptance. `phase=complete` in the journal only completes the owned workload
procedure; final command success still requires the post-release checks.
On failure the runner supplies the last acknowledged token/phase, acknowledgement
certainty and whether it durably aborted before workload changes. The command
preserves that receipt through its error wrapper. A confirmed untouched abort is
reported as `deployment-aborted` / infrastructure `not-changed`, not an unfinished
deployment. An uncertain completion write never becomes a successful report just
because the API might have committed it; the receipt marks its acknowledgement
unconfirmed and requires inspection/recovery. This keeps result reporting tied to
the journal lifecycle instead of independently guessing from a thrown message.
Preparation/deployment failures likewise preserve their original cause if
writing the failure report fails. The resulting aggregate retains both errors
and keeps the original message visible to the command-line operator; a report
IO failure never replaces the actual recovery reason.
`--acceptance-only` reruns settlement/controller/application verification for the
exact already-installed candidate without Helm, Secret preparation or migration;
it requires the policy and no unfinished operation. Approved fixture requests
still execute, so this is not a generic read-only production diagnostic.
For an adapter that retains an observer bound to the original deployment, pass
`--acceptance-request artifacts/<original-operation>/after-<request-id>/request.json`
with `--acceptance-only`. Use the saved **request**, not the adapter receipt. The
file must be regular and remain inside the checkout; its release, namespace/UID,
context, candidate, values and policy must match. Verification retains the
original operation, installed predecessor and post-deployment observation boundary
while performing fresh application journeys. It does not start a new observer,
repeat backup or grant journal-recovery/workload mutation authority. A mismatched
request or changed final configuration fails before application acceptance.

`--expected-installed-settings-digest` protects a fresh deployment's qualification
baseline. Acceptance-only instead verifies the exact installed candidate and its
complete final configuration; retaining that earlier option does not require the
candidate to equal the predecessor's settings. Its digest syntax is still checked.
The prepared production observer uses the original request's acceptance time when
revalidating its historical window. An already-ended observation is not required
to cover the later verification retry, whose fresh journeys run separately. Failed
observations, incomplete original coverage, unsettled work and missing recording
proofs still fail. Uncertain cleanup acknowledgements require inspection of the
recorded intents; this option does not replay cleanup writes.

During its baseline/settlement observation the result state is `verifying`, not
`deploying`. Failure there records `verification-incomplete` and explicitly says
no release changes were made: fix the observation/storage/access issue and retry
`--acceptance-only`. It must not report `deployment-incomplete`, request a new
backup, rerun pre-deployment application checks or imply templates need replay.

Recovery requires the original policy/values and journal workflow identity. It
reuses the recorded successful baseline checks, since a partially replaced
developer UI may be unavailable, takes a fresh recovery checkpoint and runs new
post-upgrade acceptance. A changed policy cannot silently redefine success.
Only an explicit matching recovery token can select that path; an absent journal
or two absent optional tokens are never a resumed operation. The original
installed-manifest digest remains bound in the workflow identity even after
Helm has advanced to the candidate during a partially completed upgrade.
The maintenance path rechecks the baseline under ownership before closing
admission. If that check fails on a fresh attempt, it records an aborted no-op
and releases ownership without touching workloads or HPAs. If it fails during
recovery, it preserves the unfinished journal for inspection without applying
cleanup to potentially newer traffic. Only an attempt that reached quiescence
may use the usual close-admission failure handler, and only until its final
apply has been acknowledged. Confirmed final-apply verification failures leave
traffic running; see the explicit recovery path below.
Losing the acknowledgement for an untouched abort does not permit fallback
traffic closure either: inspect the exact journal before any new operation.
The separate same-image control-topology transfer carries this same workflow
binding through its Kubernetes adapter and journal, including reverse transfer.
It rechecks the installed baseline after acquiring ownership, before any edge
patch or developer withdrawal. A fresh attempt that fails before any durable
mutation intent is closed as an aborted no-op; a recovered or uncertain attempt
keeps its original journal. Recovery cannot omit or replace its recorded policy,
values or operation identity, and never replays an uncertain template update.
The shared final-baseline check also rereads the policy-bound namespace UID and
rejects a terminating namespace. Matching names and a matching release version
do not authorize a same-name replacement namespace after a long preparation or
backup. This check runs before deployment mutations and again under HA,
maintenance or topology ownership; local paths without a policy retain their
existing version-only check.

## Planning from the installed version

### Mandatory non-disruptive preflight

Every fresh production upgrade with an installation policy performs this before
application baseline requests, recovery capture, journal ownership or maintenance:

- Require exactly one deployed Helm release and the policy-bound namespace UID.
- Read Helm's **installed** manifest and inspect its real controllers, pods and
  HPAs (not the not-yet-running candidate). Observation is bounded to 30 seconds.
- Refuse remaining execution startup fences; report the owning operation for
  separate inspection rather than automatically repairing it.
- Syntax-check the exact checksum-pinned local adapters. Source-quoting Node
  diagnostics go only to `adapter-syntax-private.log`, never ordinary output.
- Invoke the actual recovery adapter with `stage=preflight`, bounded to 60 seconds.
  For an explicit maintenance plan this is that plan's backup adapter. Verify its
  installation/input-bound prerequisite receipt, then reread the live baseline.

The reviewed adapter must implement the new preflight stage. It must inspect
local prerequisites without capturing/restoring production data or changing the
cluster: imports and runtimes, required executables, locally available helper
images, supported invocation paths (file URLs on Windows), output accessibility,
and free space against a bounded database/object estimate and scratch-copy budget.
It must not pull images, start maintenance or perform application journeys in
this stage. Small private scratch files for local checks/evidence are allowed.
This remains a reviewed adapter contract, not a sandbox for arbitrary scripts.

For a local WSL/Docker Desktop operator, verify the backup client's actual
connection boundary before a production command. A successful SQL query from
the Node process and a cached PostgreSQL image do not prove that a container
using `--network=host` can reach a proxy bound to WSL localhost. Run a bounded
read-only query from that exact client image through the existing proxy. Docker
Desktop requires its host-networking option for this invocation; changing the
option may restart local development containers and needs approval outside an
operation that only authorizes cloud activation. Verify those containers recover
before proceeding. Keep the adapter, image pins and source-read-only policy.

Cloud SQL Proxy authentication modes must also be exclusive. Reuse the reviewed
gcloud authentication when configured; do not additionally inject
`CSQL_PROXY_TOKEN`. A runner correction permits a fresh read-only preflight after
preserving its earlier receipts. It does not authorize replaying a production
deployment, republishing a protected configuration pointer or repeating staging.

Checkpoint object-reference queries must also be validated with representative
recording counts. Avoid scanning the recordings table separately for each blob
column or repeating SQL `DISTINCT`/sorting when the adapter already deduplicates
and sorts in memory. A single pass that expands the blob-key columns preserves
the complete key set, including pending/unavailable recording artifacts. Compare
the old and new reference sets locally, retain path validation and prove the
read-only production query fits the unchanged SQL deadline before publication.
Successful server recordings do not prove that an observation client received a
complete response. Keep failed client deadlines as failed evidence; use the
server recordings to establish accepted-work settlement for owned cleanup.

The receipt echoes the usual request identity, uses
`kind=rivet-deployment-preflight`, `passed=true`, and has
`checks.dependencies` and `checks.capacity`, each with `observed=true`,
`passed=true`, and an `evidence` path to a nonempty private file in that attempt
directory. Unknown/partial receipts fail closed. Existing installation adapters
must be updated and their policy checksums reviewed **before a new operation**;
do not change an unfinished operation's bound scripts/policy to adopt this stage.
Exact recovery skips fresh preparation and retains its original policy.

#### Keep the checkpoint schema current

A private recovery adapter must match the **installed** database schema, even
when the candidate release does not change it. Its read-only data-access
preflight checks the complete migration history against the installed-source
verifier before starting an acceptance observer. Capture repeats that check
inside the read-only snapshot, and local restore verifies the same schema.
An unsupported version or changed migration checksum requires refreshing the
private adapter; do not accept it by widening a numeric version assertion.

Schema 19 adds `workflow_revisions.reference_summary`. A schema-18 checkpoint
adapter is therefore stale after deploying schema 19. Validate the replacement
with a real isolated PostgreSQL dump/restore that preserves a nonempty reference
summary, all owned-table row counts and unrelated sentinel data. Keep production
capture read-only and retain the existing scoped tables and object protections.

After a maintenance schema cutover, refresh the adapter used by ordinary
rollouts from the newly installed source. Schema 21 adds the two resource
monitoring tables. Schema 22 adds endpoint releases and their captured project
rows. The object inventory must include project and dataset blobs referenced
only by frozen releases. Exercise a streamed checkpoint above the former 100 MiB
buffer limit and restore it using the exact installed schema. Verify the
published pointer with the hosted production preflight before the next rollout.

For a repair confined to this private adapter, retain the successful application
qualification and immutable images. Preserve the failed preparation receipts,
verify observer cleanup and unchanged live workloads, then publish one new
immutable private installation bundle and its protected configuration pointer.
Use the acknowledged configuration publication receipt as the baseline so an
older preparation file cannot restore an outdated installation pointer or values.
Run the repaired preflight with the actual production CI identity before a new
explicit production attempt. A backup-adapter repair does not require another
application image build or a repeated staging rollout.

Schema 24 adds `workflow_events`; schema 25 adds `workflow_event_run_results`.
A frozen schema-23 adapter must be rebuilt against the installed schema, with
both tables added to its owned backup scope. Keep exact migration-history and
checksum validation. Verify nonempty event payloads and run-result rows through
a real dump/restore, including Unicode, nulls, transaction identity fields and
unresolved-operation data; also retain complete owned-table counts, object-key
coverage and unrelated-data protection. Changing only a numeric version check
does not establish a usable recovery packet.

#### Implementing and preparing the private adapter

`lib/deployment-adapter-preflight.mjs` provides the reusable local implementation
of this contract. A reviewed private adapter calls `runDeploymentAdapterPreflight`
for `stage=preflight`, and keeps actual recovery capture in a separate branch.
Its requirements bind the installation and installed baseline, a nonempty
checksummed dependency inventory, cached PostgreSQL image ID, explicit tool
paths and positive database/object/copy/reserve capacity bounds. Capacity uses
integer byte arithmetic and checks the actual output filesystem, including a
small exclusive scratch-write/readback test. It never relaxes a capture bound
merely because the machine has more free space.

The fixed local checks are Helm version, **client-only** kubectl version, SQL
proxy version, tar version, cached-image inspection and a reviewed operator
probe. They do not pull images, start containers, authenticate to a cluster,
read production keys or invoke backup/restore. Failures do not produce a passed
receipt. Run this utility only inside the shared bounded adapter supervisor:
the outer 60-second timeout owns whole-tree shutdown. Do not add nested timeouts
that terminate just a probe parent and orphan its browser/SDK descendants.

`deployment-adapter-local-probe.mjs` is the Windows installation probe. Its
configuration is private and checksum-pinned. It verifies the exact clean
installed-schema helper checkout, PostgreSQL and schema imports, an actual
native esbuild transform, local Cloud SDK version, and DPAPI round-trip using
**synthetic bytes**, not a production key. It uses file URLs for imports. A
reviewed explicit esbuild binary is supplied to both this probe and the actual
capture helpers, preventing a successful probe in one dependency tree from
hiding a missing optional binary in the helper's tree.

The probe discovers the real acceptance test through
`yarn studio-server:ui:observe --config <reviewed-config> --list`, then launches
headless Chromium against static local content with offline context and a
closed proxy. Direct Node networking is blocked during imports. The reviewed
acceptance test must additionally refuse execution when
`RIVET_LOCAL_DEPLOYMENT_PREFLIGHT=1`; collection must not accidentally turn into
live acceptance if runner arguments drift. These are local prerequisite tests,
not a whole-UI or provider availability certificate.

Preserve completed deployment packets. Create a new ignored private kit, seal
new dependency/configuration/adapter hashes, and use a new policy. On Windows,
restrict the whole kit to the operator, SYSTEM and Administrators; POSIX file
modes alone do not establish Windows privacy. Do not copy a sealed kit to a new
path and reuse hashes blindly: materialize the actual paths and re-review/reseal
the dependencies before operation admission. Pin the recovery container by
image ID, not an unchecked mutable tag. Keep production data and keys out of Git.

Before a maintenance window, use the reviewed adapter's **online** backup path
to qualify the complete capture/isolated-restore pipeline while production stays
up. This is separately authorized read-only production capture, not the local
preflight, and its elapsed time is outside downtime. It exposes real object
growth, archive-size limits, credentials and storage dependencies early. It
does not replace the fresh frozen checkpoint after quiescence. Keep generation
and checksum checks when reusing local object bytes or retained cloud versions;
do not speed up recovery by skipping validation or uploading production data.

The next operation still needs a fresh live installation/settings snapshot,
normal exact-source publication/CI, route planning and explicit deployment
approval. A local readiness pass has no maintenance waiver, expiry extension,
publication or deployment authority. Never treat a copied historical settings
template as a fresh capture. Acceptance should resolve the actual current Helm
authentication references rather than use stale settings from an older release.

Use the normal exact manifest/source, values and policy arguments plus
`--preflight-only` to run just these checks. Add the same maintenance selection
and original plan if that is the proposed route. It needs no `--confirm`, writes
`deployment-preflight.json` and private prerequisite/settlement evidence, and
does not claim a journal, apply Helm, prepare Secrets, run migrations, capture a
backup or execute acceptance fixtures. It cannot combine with resume tokens,
`--acceptance-only`, `--plan-only` or `--dry-run`.

This is not authorization, provider qualification, or a held lease. A subsequent
apply repeats it and still needs confirmation, backup, ownership and under-lease
baseline checks. A completed preflight does not promise future quotas/capacity
or eliminate a later infrastructure failure. The old offline dry-run and version
route planner retain their narrower purposes.

### Verification-only recovery after final cutover intent

Maintenance journals now retain the verified frozen checkpoint location and a
versioned `finalApply` checkpoint. Protocol 2 records intent before final Helm,
then records its real acknowledgement **before** inspecting inventory. It never
changes `acknowledged: false` into true because later reads look healthy.
Observed workload, HPA and PVC identities are recorded separately.
An uncertain final apply, observation disconnection or lost completion reply
never triggers automatic traffic closure, template replay or data
rollback. The journal remains incomplete unless completion actually committed.

After diagnosing the real failure, use all original source/manifest, policy,
values, installation and (if present) maintenance-plan inputs, with:

```text
--resume-cutover <exact-original-token> --verify-only --confirm <release>
```

This explicitly claims only an expired lease of the same unfinished `resuming`
cutover, with the original safety/workflow identity and a recorded final-apply
intent or legacy protocol-1 acknowledged inventory.
It rechecks:

1. Original frozen request/receipt identity and every retained backup artifact's
   checksum. It does not trust a `verified.json` marker or capture a new backup.
   Schema-changing waivers also reverify retained restored-copy migration proof,
   its exact candidate image/schema binding and verification artifact bytes.
2. Namespace and final workload/PVC UIDs, deployed Helm status, and the entire
   stored final Helm manifest against the exact candidate render (ignoring only
   hook objects, transient metadata resourceVersions and policy-bounded elastic
   replica counts).
   If post-Helm inventory was lost, match the complete approved controller/HPA
   name/kind set and the original PVC UIDs, freeze the observed current controller
   identities, then reconfirm them after settlement. Intentional controller/HPA
   recreation during maintenance is not compared to its obsolete pre-stop UID.
3. Fresh stable workload/HPA settlement, approved live environment/command,
   storage-mount and service-account settings, no startup fences, and unchanged
   installation/UIDs after observation. Same-image manual execution-setting
   changes do not disappear behind an unchanged stored Helm manifest.
   Kubernetes may omit a literal empty `EnvVar.value` that Helm renders as `""`;
   only that omission is equivalent. Nonempty values, `valueFrom` sources,
   environment ordering, arguments and commands still retain their checks.
4. Durable same-operation completion, then normal controller activation and
   approved application acceptance. Workload procedure completion is still not
   application acceptance.

Only journal claim/heartbeat/completion/release writes are allowed in this path;
there is no Helm apply, Secret update, migration, scale, deletion, backup capture
or workload exec. Approved after-acceptance fixtures still execute, so it is not
a generic read-only diagnostic. A failed check retains precise recovery guidance
and leaves existing workloads untouched. Recovery never steals a valid lease.

If final completion already committed, inspect it and use `--acceptance-only`
instead, without a maintenance plan or cutover flags. It checks the exact installed
candidate/schema and normal final acceptance without re-demanding qualification
that maintenance explicitly waived. It cannot apply a release or turn a waiver
into qualification evidence. Both recovery routes use the same checks for deployed
Helm status, stored candidate configuration, live execution settings and startup
fences before and after stable observation, then recheck namespace/release identity.
The final full inventory is checked with the same settlement inspector: readiness,
controller/pod identities, revisions, capacity and HPA policy must still match the
stable window's fingerprint. A pod that becomes unready or is replaced just after
that window invalidates completion, even if settings and images are unchanged.
Final reads must also remain within the bounded observation-gap allowance
(2.5–10 seconds). Slow management reads require fresh verification, never a Helm
replay or an automatic workload restart.
Acceptance-only verification cannot mark a failed Helm release or same-image
settings drift as successful merely because its application journey passes.
Helm may retain a higher historical replica count after a busy upgrade: only
explicitly autoscaled targets may differ, and their saved counts must be within
the candidate's unchanged bounds. This reuses settlement's capacity policy;
static developer capacity, HPA/controller policy and application settings stay exact.
If final-apply intent is absent, validation is still active, the installed
Helm release differs from the candidate, resources change during observation,
or retained bytes are unavailable, this path
refuses admission. Inspect the actual operation and use ordinary exact-token
recovery only when re-quiescence is appropriate; do not fabricate a marker or
edit a journal to force verification. Historical journals do not acquire this
capability merely because the deployment tool was updated. No automatic write
retry, image rollback, backup restore or skipped failed check is introduced.

### Regression evidence and its limits

Implementation ownership stays within `deploy/studio-server/scripts/`:

| Owner                                   | Responsibility                                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `deploy-kubernetes-release.mjs`         | Select the complete route and coordinate the shared final-configuration checks.                                |
| `lib/managed-release-cutover.mjs`       | Own maintenance phases, final-apply intent/acknowledgement and exact-token recovery.                           |
| `lib/maintenance-deployment-plan.mjs`   | Validate explicit approvals, frozen metadata/artifacts and restored-copy migration proof.                      |
| `lib/deployment-readiness.mjs`          | Compare approved manifests, live execution settings and retained identities.                                   |
| `lib/kubernetes-release-settlement.mjs` | Own replica bounds, stable health observation and its final freshness/identity check.                          |
| `lib/ha-scenario-evidence.mjs`          | Assemble independent exact-run qualification observations; never turn a maintenance waiver into a certificate. |

New deployment modes should reuse these owners. Do not add another environment
normalizer, capacity parser, write-retry loop or operation-specific safety bypass.

The actual command stand-in tests use real Helm renders, optional-generation-free
GKE-shaped HPA responses, stale workload resourceVersion rejection, concurrent
autoscaler journal changes/sampling leases and final-observation connection loss.
They check failed prerequisites before mutations and verification recovery with
corrupted backup bytes, retained identities and no additional deployment writes.
The schema-changing waiver cases use an older installed schema and an exact
candidate without HA evidence. They cover missing migration approval, unavailable
restore prerequisites before downtime, failed restored-copy validation before live
DDL, lost final Helm replies, failed post-Helm inventory, verification-only
completion and subsequent acceptance-only checks. Intentional removal/recreation
of the autoscaler during validation is followed by a fresh completed controller
sample; the old Deployment UID is not reused as controller identity.
Acceptance-only regressions reject failed Helm status, changed stored/live
settings and startup fences before any after-acceptance fixture runs; bounded
historical HPA-grown capacity remains acceptable without workload mutations.
They also inject readiness loss and pod replacement between stable observation
and the final inventory read, requiring verification-only refusal without writes.
Migration-proof regressions reject redirected checkpoint directories and unknown
or mismatched receipt stages, including when both retained files were edited.
Unit suites retain interrupted/unknown apply, lease loss and lost-acknowledgement
coverage. The readiness suite runs in `studio-server:verify:kubernetes`.
Migration adapter receipts in command stand-ins are synthetic: they prove the
orchestration and refusal rules, not that a particular production backup/image
has been migration-tested. Each real schema-changing operation still requires
the reviewed adapter to produce actual restored-copy proof from its own frozen
checkpoint. Run the focused route cases with:

```powershell
yarn node --test deploy/studio-server/scripts/maintenance-deployment-plan.test.mjs deploy/studio-server/scripts/managed-release-cutover.test.mjs deploy/studio-server/scripts/deployment-readiness.test.mjs deploy/studio-server/scripts/deployment-command.test.mjs
yarn workspace @valerypopoff/rivet-studio-server-api run test:migration-managed
```

The existing PostgreSQL/MinIO integration separately verifies real scoped
restoration, writer fencing, deployment migration ownership, unrelated SQL/S3
preservation and supervised recovery using synthetic local data. Keep it distinct
from the command stand-in's synthetic migration receipts and from any operation's
required exact-image, frozen-checkpoint proof.
These are local simulated-control-plane results, not GKE/provider qualification
or permission for another deployment or paid rehearsal.

`--plan-only` reads the selected installation and writes `upgrade-plan.json`
without applying resources or running adapters; it needs no `--confirm`.
It is separate from offline `--dry-run`. The planner walks at most 16 promoted,
digest-verified predecessors using immutable `manifest-<digest>` registry tags.
The installed version, not the mutable publication pointer, selects the start.
Each edge must meet schema and, for HA, exact image/browser/topology evidence.
Corrupt or unavailable manifests never become a guessed route.
An unknown or invalid installed schema-reader version reports
`maintenance-required` before lineage traversal, including when the manifest
digest is already the candidate. An absent number is not evidence of reader
compatibility.
A matching candidate digest also cannot hide a different numeric schema version
in the installed Helm metadata: the planner reports `maintenance-required` and
asks for installation inspection, rather than claiming `already-installed`.
This is not authority to change the database or guess its actual schema.

A direct route proceeds through the workflow. If publishing advanced A -> B -> C
while the installation stayed at A, the plan identifies the qualified B, C hops
with exact source SHA/chart/images. Each hop must execute from its pinned clean
source/chart with recovery and acceptance checks; the command does not silently
switch checkouts or deploy B using C's chart. A multi-hop plan stops before
mutation with those concrete inputs. A missing exact pair is reported as
`qualification-required`; it does not become a maintenance waiver. No CI run,
provider rehearsal, publication or deployment is started by planning.

Scale-up during deployment adds provider requirements: autoscaling evidence v2
includes `upgrade-scale-up-only` and `paused-upgrade-scale-up` alongside the v1
checks. Historical v1 receipts remain readable but do not authorize the new
coordination. Local regression success is not v2 provider qualification.

### Online rollout planning

Add `--require-online` when both the editor and published endpoints must stay
available. An ordinary image rollout requires settled developer overlap and
provider evidence for both editor handover and protected published requests on
the exact image pair. With `--plan-only`, an ordinary rollout reports
`continuity-required` for an installed singleton.

For a singleton with paired published execution pools, select the separate
`--require-online --online-editor-adoption <receipt.json>` route. It retains
the installed application and schema while transferring editor ownership to
the overlapping topology. Use `--plan-only` to bind the exact qualification
and render, then `--preflight-only` before the approved handoff. Resume with
the existing journal token. Recovery rechecks a replacement's identity,
authenticated editor access and routing before continuing a retirement.
[Online first adoption](../online-editor-overlap-plan.md#operator-inputs-and-recovery)

Keep the same flag and inputs for an owned rolling recovery. Temporary proxy
floors from recovery are recognized only for the exact configuration and token.
[Developer backend overlap](../developer-backend-overlap.md) ·
[Provider qualification](automated-runtime-qualification.md)

## Explicit maintenance route, including forward schema changes

`--maintenance-cutover --maintenance-plan <private-plan.json>` admits a reviewed
interruption with qualification recorded as **waived**, not passed. It replaces
operation-local source-string transforms; do not patch the deployment program to
skip gates. This route requires an existing promoted installation, a fresh
frozen recovery checkpoint, and a bound
namespace UID. It cannot be combined with rollback, topology transfer,
single-machine mode or `--resume-ha`.
The combined route decision is exported as `deployment-route.json` before
application journeys, backup capture, journal acquisition or workload changes.
It binds the installed and target releases/schemas, maintenance approval and
qualification status; it never marks waived qualification as passed.

The plan is a regular file within this repository (normally ignored under the
operation's `artifacts/` directory). Its exact bytes are hashed into the shared
cutover journal. Example shape; placeholders are intentionally not valid approval:

```json
{
  "formatVersion": 1,
  "kind": "rivet-maintenance-deployment",
  "release": "rivet",
  "namespace": "rivet",
  "context": "explicit-reviewed-context",
  "namespaceUid": "exact-live-namespace-uid",
  "candidateManifestDigest": "sha256:<candidate-manifest-digest>",
  "installedManifestDigest": "sha256:<actually-installed-manifest-digest>",
  "installedManifestPath": "artifacts/<operation>/installed-manifest.json",
  "valuesDigest": "sha256:<exact-operator-values-or-env-file-bytes-digest>",
  "issuedAt": "<approval-time-ISO>",
  "expiresAt": "<admission-deadline-ISO-within-two-hours>",
  "accepts": { "interruption": true, "qualificationWaived": true, "dataLoss": false },
  "reason": "<operator-approved reason and interruption scope>",
  "backup": {
    "script": "artifacts/<operation>/reviewed-backup-adapter.mjs",
    "sha256": "sha256:<reviewed-adapter-bytes-digest>"
  },
  "schemaMigration": {
    "fromVersion": 16,
    "toVersion": 17,
    "script": "artifacts/<installation>/reviewed-migration-validation.mjs",
    "sha256": "sha256:<reviewed-migration-adapter-bytes-digest>"
  }
}
```

The installed manifest must itself be promoted and hash to the recorded live
Helm manifest digest. It need not be the immediate **published** predecessor;
the maintenance procedure stops old readers before starting the
candidate. It does not certify mixed-version compatibility or reverse-image
rollback. Other applications sharing a DB instance remain outside this release's
ownership and must be excluded from the recovery adapter's scope.
The plan also binds the operator values/environment file checksum. All release
modes read that input once and use a private frozen copy for rendering and Helm,
so editing a settings file during a long drain cannot redirect the later phase.

Omit `schemaMigration` for an unchanged schema. A forward schema change requires
this explicit extra approval: versions must match the exact baseline/candidate,
and the migration adapter's bytes must match the reviewed checksum. A downgrade,
unknown live schema, missing adapter or mismatched transition fails before
downtime. A two-stage/intermediate deployment cannot bypass these rules.

### Restored-copy migration validation

Fenced validation of an installed HA layout retains both execution pool
controllers, the active slot and the request-continuity configuration. The
maintenance overlay pauses autoscalers, sets proxy and web replicas to zero,
and fences the API. The chart permits those pauses during validation while
still checking the pool and gateway identities. The serving render requires
the normal autoscaler policies again. This also applies to the single-worker
staging profile. Helm lint and template both use the selected namespace so the
chart checks the staging namespace rule consistently.

The installation's reusable migration adapter uses the same private
`--request/--receipt` protocol as backup adapters. It accepts two stages:

1. `migration-preflight`: before downtime, verify the pinned candidate API image
   and local restore environment are actually available. Return kind
   `rivet-maintenance-migration-preflight`, `passed`, `supportsSchemaMigration`,
   `candidateImageVerified`, `restoreEnvironmentReady` and `unrelatedDataExcluded`
   as true, with checksummed nonempty verification evidence. This stage must not
   start a production migration, capture production data or modify workloads.
2. `migration-validation`: after release readers stop and the fresh frozen
   checkpoint is verified, restore **that checkpoint** only into isolated local
   scratch storage, run the exact candidate image's migration, verify its target
   schema and saved-data preservation, and settle all children before returning.
   Never point the candidate migration at production during this stage.

Both requests include `schemaMigration` with `fromVersion`, `toVersion` and
`candidateApiImage` (repository plus immutable digest). The actual validation
also binds the checkpoint request ID, checkpoint receipt SHA-256 and local
checkpoint directory to the original token, plan and release identities.
`checkpointReceiptDigest` hashes the UTF-8 bytes of
`JSON.stringify(parsedCheckpointReceipt)`, not the receipt file's whitespace.
Echo these bindings, `formatVersion: 1`, a fresh `verifiedAt`, and an `artifacts`
inventory containing at least one `role: verification` file with its SHA-256.
The receipt must echo the exact request `stage` and `checkpointDirectory` as well;
retained validation must still name its own original frozen checkpoint directory.
Redirecting both request and receipt to another location cannot pass recovery.
The validation receipt kind is `rivet-maintenance-migration-validation`; require
all of `isolatedRestore`, `migrationApplied`, `targetSchemaVerified`,
`preservedDataVerified`, `oldDatabaseReadersStopped` and `unrelatedDataExcluded`
to be true. The reviewed adapter owns the actual restore/migration and any
installation-specific read-only checks for Rivet database consumers outside the
Helm release. An unclassified consumer blocks migration, not another app's data.

The tool verifies the bindings and bytes, rechecks that validation did not alter
the backup, and admits live migration only after this proof. A failed, timed-out
or uncertain adapter pauses the owned cutover without applying candidate DDL.
There is no automatic adapter retry, schema rollback or production backup restore.
The existing single migration owner and database restore/job fences still apply.
Downtime includes frozen capture and restored-copy migration validation; this
route deliberately makes no HA/zero-downtime claim. The adapter is reviewed once
per installation and consumes release identities from requests, not per-release
source-string patches.

The two-hour deadline limits **new admission**. It is rechecked immediately before
ownership acquisition, after inventory, so slow preflight reads do not admit an
expired plan. A validly started operation can finish later.
Explicit `--resume-cutover <token> --maintenance-plan <same-file>`
can recover an expired admission only when the live unfinished journal has that
exact token, candidate and plan digest. It cannot start another operation or
replace an approved plan with edited settings. Recovery re-quiesces and captures
a new checkpoint, including writes accepted during a partially completed resume.

`--dry-run` performs offline source/chart/render checks. It does not read the live
release, prove ownership/capacity, create a backup, or authorize a later run.

## Fresh maintenance ownership claim

### Management-document transport and pause diagnostics

Maintenance journal create/replace and UID/resourceVersion-bound HPA deletion
use exclusive `0600` JSON files in the runner's private temporary directory,
not `kubectl -f -`. A fast child closing stdin can otherwise produce a Windows
pipe error independently of its exit status. This change avoids that transport
race; it does **not** ignore pipe errors, infer a successful write from exit 0,
retry a write, weaken CAS or alter the exact-token recovery procedure.
The file stays available until the command physically closes. Final removal
has bounded local filesystem retries; a cleanup error retains any primary
operation error instead of replacing its recovery instructions.

Each failed CLI attempt writes a new `deployment-failure-<uuid>.private.json`
under `--artifacts` and prints its location. It preserves bounded nested
`cause`/`AggregateError` messages, stacks and error codes, not arbitrary adapter
properties, environments, request bodies or stdout. Earlier reports are never
overwritten. Error messages themselves may contain private installation details:
restrict the directory's Windows ACL/POSIX permissions, keep these files out of
Git/public CI uploads and sanitize them before sharing. A diagnostic-write
failure cannot replace the deployment failure or mark it successful.

The October maintenance pauses were not reproduced with their original nested
causes; no precise production root cause is claimed retrospectively. Local
regressions exercise real CLI execution against strict Helm/Kubernetes stand-ins,
including refusal of piped management input and a nested failure during failed
diagnostic export. Existing interruption and lost-acknowledgement checks remain
the authority for recovery behavior. No healthy release should be reapplied
merely to obtain a better diagnostic.

The maintenance strategy rereads journal admission **after** workload inventory,
immediately before its first ownership write. Inventory can overlap an idle
autoscaler sampling tick; using the earlier resourceVersion would incorrectly
reject a valid deployment before downtime. Both a completed cutover journal and
a completed foreign-kind autoscaler journal use this fresh observation. The
existing Kubernetes adapter retains the raw journal's CAS version even when the
strategy sees no pending cutover.

Across preparation and the final read, retain the original journal UID, release,
namespace, manifest, policy and protocol bindings. A disappeared/replaced journal,
changed binding or different non-sampling owner blocks admission. Completed
autoscaler sampling may advance its token, runner and version, but an unfinished
intent or active operation cannot be taken over. The existing bounded GET-only
wait for an idle sampling lease remains supported. Check approval expiry again
after the read/wait; an expired fresh attempt cannot acquire ownership.

The claim is still one CAS, not a retry loop. A sampling tick after the final
read can legitimately win that CAS. A conflict or lost response stops before
workload changes and retains the proposed token for explicit inspection; never
assume a failed reply means the journal was not written. Exact-token recovery,
backup, schema and baseline checks remain unchanged. No operation-specific
loader, release hash or cluster identity is required by the permanent fix.

Local regressions exercise inventory-time sampling through the actual CLI with
strict Helm/Kubernetes stand-ins, then inject a last-moment CAS conflict and a
lost accepted-claim acknowledgement. They require one write and no workload
mutation on either failure. Focused tests cover same-kind refresh, identity and
policy drift, unfinished work, failed reads and approval expiry during refresh.
These are local tooling checks, not production deployment or GKE qualification.

## Frozen recovery adapter

### Refresh installation-specific recovery packets

An adapter packet from an earlier deployment is not automatically reusable.
Before downtime, rebind its exact installation/source/schema, table ownership,
dependency hashes, client configuration and acceptance fixtures to the new
operation. A schema-17 restore verifier is not evidence for an installed schema-18
database, even when the next release does not change the schema. Exercise native
imports, local restore and headless-browser prerequisites before quiescence.

Online preparation may warm a private object cache. Reuse bytes only after a
fresh snapshot-reference inventory and exact generation/size/checksum checks;
it never substitutes for the final frozen SQL capture, object coverage and key
recovery. Keep settings and recovery files out of Git/uploads and restrict their
directory ACLs on Windows as well as POSIX modes. Preserve prior packets and
diagnostics rather than overwriting them to make a new operation appear verified.

After the journal is owned, release autoscalers and admission stop, and all old
writers disappear, the command invokes the reviewed, hash-pinned `.mjs` adapter:

```text
node <adapter> --request <private-request.json> --receipt <private-receipt.json>
```

There is no shell interpolation, automatic retry, production restore, backup
upload or generic whole-database dump. The environment-specific adapter is
reviewed code, not an arbitrary operator command string. It must perform
read-only production capture and restore verification only in isolated local
scratch storage, settle its children, exclude unrelated tables/objects and keep
credentials in private local files. Hash-pin all helper dependencies it invokes
as part of that review; pinning the entry script alone cannot audit its imports.

Each invocation gets a new private directory and request ID. The request binds
release, namespace, context, namespace UID, cutover token, plan digest and both
manifest digests. The receipt must echo requestId, token, namespaceUid,
operationPlanDigest, installedManifestDigest and candidateManifestDigest, plus:

```json
{
  "formatVersion": 1,
  "kind": "rivet-frozen-recovery-checkpoint",
  "databaseRestoreVerified": true,
  "objectReferencesCovered": true,
  "encryptionKeysRecoverable": true,
  "unrelatedDataExcluded": true,
  "artifacts": [
    { "role": "database", "path": "rivet.dump", "sha256": "sha256:<digest>" },
    { "role": "objects", "path": "referenced-objects.archive", "sha256": "sha256:<digest>" },
    { "role": "keys", "path": "recovery-keys.private", "sha256": "sha256:<digest>" },
    { "role": "verification", "path": "local-restore-verification.json", "sha256": "sha256:<digest>" }
  ]
}
```

All artifact paths are unique regular files inside that checkpoint directory;
checksums are streamed, so large object archives are not loaded into memory.
The checkpoint directory's physical identity and repository containment are
rechecked after the adapter returns and before recording verified success;
replacing it with a symlink/junction or another directory invalidates the result.
Checkpoint request/receipt bytes must stay unchanged during verification. The
backup adapter may create its receipt, but may not rewrite its input request;
the migration adapter may create its own proof, but may not edit the frozen
parent metadata. Both proof paths compare persisted metadata to the bytes they
actually validated before returning success. A mismatch preserves partial files
and blocks `verified.json` and live installation rather than trusting a stale
in-memory object.
An object inventory alone is not recovery data: the reviewed adapter must ensure
the referenced object versions can actually be recovered. The deployment tool
verifies binding, inventory and bytes; the adapter's reviewed implementation is
responsible for the actual scoped restore/reference/key checks. A receipt is
not provider availability qualification.

Release-owned workload/HPA changes use freshly inspected immutable UID and
resourceVersion preconditions. Unknown reader controllers or active migration
Jobs block quiescence. An ordinary recovery may explicitly quiesce again; it
retains previous final-apply metadata as history before leaving `resuming`.

Failed/uncertain adapters block installation. Their logs stay in
`adapter-private.log`, not console output. Inspect them privately; never commit
or upload settings, keys or data. Preserve the original request/receipt and use
explicit journal recovery, not blind replay. POSIX modes are restrictive; on
Windows retain the existing private workspace ACLs as well.
An adapter timeout stops only its freshly spawned process tree (a private
process group on POSIX, creation-time kernel job on Windows). Shutdown confirmation has a
separate five-second bound and requires both parent closure and tree-stop
confirmation. Unconfirmed shutdown blocks installation and requires the operator
to settle those children before recovery. The reviewed adapter must still settle
any detached daemons or remote jobs itself; OS process-tree termination is not
proof about such work.
On POSIX, successful `kill(-pgid, SIGKILL)` acknowledges signal delivery, not
completed shutdown. After signalling the exact freshly owned group, the tool
uses bounded `ps -axo pgid=,stat=` snapshots until no live member remains and
the adapter has closed. Suspended (`T`) members still block; terminal zombies
may await their parent's reaper but cannot continue backup writes. Other groups
are ignored and never killed. Missing/failed/malformed process inspection or a
hung inspector produces **unconfirmed shutdown**, not permission to recover;
the same five-second deadline bounds and stops the current inspector. The host
must provide a compatible `ps`. Windows assigns the adapter and descendants to
the existing `KILL_ON_JOB_CLOSE` job before execution, requests shutdown by
closing its private control pipe, and accepts only an owner exit that confirms
zero active job processes. Finite adapters may exit normally after that same
tree-settlement check; persistent proxies continue to reject spontaneous exits.
The five-second outer deadline and fail-closed recovery behavior are unchanged.
This avoids the confirmed taskkill/WMI failure in the 2026-11-27 parallel local
gate. Isolated deployment fixtures must copy the source-owned PowerShell helper
as well as JavaScript; a missing helper is a failure, never a fallback.
The regression suite covers delayed child death after parent closure, terminal
versus suspended members, unrelated groups and failed/hung inspections, alongside
the real listener/late-write regression. No backup or migration write is retried.
Local verification (2026-10-28): the combined maintenance/operation/cutover/CI
set passes 121 tests on offline Linux Node 24.21.0, and the real child-listener
case passes ten consecutive runs. Windows passes the 31 maintenance and 14 CI
tests. Retained local logs are `artifacts/ci-maintenance-support-linux.log`,
`artifacts/ci-maintenance-windows-final.log` and `artifacts/ci-history-windows-final.log`.
The real-process shutdown regression gates child writes on an explicit recovery
signal sent only after confirmed shutdown. It also attempts exclusive rebinding
of the child's verified loopback port. A parallel fixture may reuse a freed port;
the exact child's absence or terminal state remains authoritative, and an
unrelated listener is never stopped. A negative control proves a live,
connection-resetting listener prevents that bind. TCP `ECONNRESET`/`ECONNREFUSED` differences during connection
establishment are not shutdown authority; neither a reset nor a timeout proves
exit. This avoids the Linux CI errno race without accepting a surviving child or
weakening production process-group or kernel-job confirmation.
Verification (2026-10-29): all 32 maintenance-plan tests passed without skips on
Windows and offline Linux Node 24.21.0. The live-listener negative control and
real child-shutdown case also passed ten consecutive Linux runs. Formatting,
lint, test-style and documentation-link checks passed. This is local regression
evidence, not a deployment or qualification run.
Do not assert that a child must stop before an arbitrary wall-clock write timer:
on loaded Windows hosts, tree termination may legitimately take longer while
recovery remains blocked.

## Validation and honest completion

Already-HA maintenance retains controller kinds/names and PVC identities. Public
tiers remain at zero, schedulers/background claimers remain off, APIs deny
application requests and socket upgrades, but actual health/DB checks still run.
Readiness is not forced green. Validation probes use rendered container names
and ports; they must not assume that the execution container is named execution.
Fenced validation pods alone skip preStop sleep. Before reopening, these
OnDelete owners stop so none retain the maintenance environment. Legacy-to-HA
adoption keeps its existing temporary singleton path.
Final resume disables the migration hook already verified during validation;
it does not run the same migration Job a second time. The next release still
generates its own normal migration policy from its immutable manifest.

Both ordinary and maintenance releases export `release-settlement.json`:

Each observation attempt first overwrites any earlier receipt with a sanitized
in-progress, not-settled result. A failed first read or parse cannot leave an
older success looking current; an in-progress receipt after interruption is not
settlement evidence.

- Every intended workload observes its generation and has the candidate images.
- Deployment/ReplicaSet and StatefulSet revision/Pod UID owner chains agree.
- No old, unknown-owner, Pending, failed or terminating serving pods remain.
- Live desired replicas are satisfied. HPA/custom-controller growth within the
  rendered policy is valid; seven is a baseline, not a hard-coded success count.
- Live HPA target/range/metric/behavior policy matches the rendered policy and
  its scaling conditions are healthy; custom controller configuration matches.
- The observation remains settled for 30 seconds; owner/revision/count changes,
  backward clock movement or more than 10 seconds between complete inventories
  restart the default window. A slow read cannot count its blind interval as
  stability or report success after the deadline. Terminal migration-hook
  history is not a serving pod.

HPA comparisons normalize [Kubernetes API defaults](https://github.com/kubernetes/kubernetes/blob/v1.35.0/pkg/apis/autoscaling/v2/defaults.go),
not an assumed cluster-wide downscale window. Missing HPA observed-generation
status is supported on older clusters; a supplied stale generation is rejected.

The maintenance and normal HA journals do not complete until this gate passes.
After the journal is released, `execution-autoscaler-activation.json` separately
requires a fresh successful controller observation for the exact manifest/policy.
Its journal must be `complete` with a released lease. A fresh demand sample in
an unfinished fencing/draining/removal intent does not confirm activation, even
when its lease has expired. Legitimate in-progress scale-down is allowed to
finish; this observer does not interrupt or restart it. HA completion also
reconfirms each owner's UID, readiness and revision after reading its status.
Activation likewise replaces any prior success with an in-progress receipt
before its first journal read.
That observation cannot happen while deployment owns the shared journal. A
missing activation returns a nonzero command result with an explicit
"workloads settled, autoscaling not verified" outcome; it does not close healthy
traffic or pretend the earlier deployment failed to apply. No custom controller
means this additional check is skipped without a Kubernetes read.
Settlement failure after maintenance resume closes admission again while the
runner still owns its lease; post-journal activation failure does not. No force
deletion, schema rollback or backup restore is automatic.
Healthy observation is not proof of future provider availability. Live-data
acceptance should check recovery invariants and reference reachability, not exact
row-count equality after traffic has resumed: legitimate new writes are expected.

## Local regression coverage

`yarn studio-server:verify:kubernetes` registers plan/checkpoint, fenced validation,
settlement, capacity and existing ownership/recovery suites. Coverage includes
delayed/flapping routing withdrawal, restart/error observation resets, fresh
no-op versus old revision, insufficient/stale load, lost acknowledgements,
expired plans versus exact recovery, mismatched/changed backup artifacts,
premature Helm success, healthy scaled-up releases, stalled observations,
unfinished autoscaler intents, peer failure during route propagation, changing
Pod inventories, execution owners changing during sequential sampling, metric
expiry during final capacity confirmation and settlement failure.
These tests do not change GCP or replace an actual exact-image provider proof.
`deployment-operation.test.mjs` runs the same eight-case lifecycle matrix against
all three actual strategies: completion/protocol compatibility, uncertain initial
ownership and exact-token recovery, changed recovery binding, expired lease,
failed heartbeat, untouched abort, failed abort acknowledgement and lost
completion acknowledgement. Existing strategy tests retain mode-specific drain,
late-heartbeat, failed-resume and routing propagation coverage.

`deployment-command.test.mjs` additionally launches the **real deployment CLI**
in an isolated temporary clean Git repository containing the current sources
and chart. The fixture creates its ignored `artifacts` parent before allocating
a unique workspace; a fresh checkout must not depend on earlier local diagnostics or a
previous CI step. The missing-parent/concurrent-allocation regression starts
with an empty temporary checkout. Cleanup removes only the exact fixture child,
never the shared artifacts parent or another operation's diagnostics.
Independent CLI journeys run in a suite capped at three concurrent cases. They
never share a fixture checkout, state lock, simulated clock or child process;
commands and interruption/recovery assertions within each case remain sequential.
This bounds CI wall time without weakening deadlines, skipping safety scenarios
or changing the production deployment runner.
The repository-contract lane separately prepares only pinned migration Git
evidence after a shallow checkout, using `scripts/ci/prepare-migration-history.mjs`.
It retains the complete source/import/consolidation ledger validation without
downloading every historical branch and tag. The helper fails closed on missing
trees or identity mismatch and never changes the checked-out release. See
[Build and CI](../../BUILD-AND-CI.md) for deadlines and local regression coverage.
Git admission, immutable manifest validation, argument parsing,
private backup/acceptance adapter subprocesses and real Helm lint/render run
normally. A test-only Node preload maps exactly the selected Helm/kubectl
executables to strict local stand-in child processes; an empty kubeconfig
prevents accidental cluster access. Unknown operations fail rather than passing
through to a service. The stand-in maintains workload/Pod UIDs, resourceVersion
preconditions, retirement state and durable journals across CLI invocations.
StatefulSet reconciliation distinguishes normal `RollingUpdate` replacement
from HA's explicit `OnDelete` retirement instead of treating both as manual rolls.
Polling wall/monotonic clocks are simulated together to avoid real propagation
waits. The simulated wall-clock offset persists across interrupted command and
recovery/verification invocations, so a released lease cannot appear active
because the test clock restarted. This does not alter production timeouts or
prove GKE convergence.

These command tests cover pending-release discovery, failed-backup admission,
wrong-installation acceptance receipts before backup or mutation,
and interrupted rolling/maintenance/topology operations followed by exact-token
recovery. They assert that recovery retains the same policy/input/operation
identity, captures a fresh recovery checkpoint, does not repeat an acknowledged
baseline or an uncertain begin, and reaches post-upgrade acceptance. The
direct non-HA case checks the shared Helm flags and migration rollback policy.
A combined lost-template-acknowledgement and diagnostics-write failure checks
that the maintenance recovery token and truthful incomplete result survive. The
verification-only coverage also injects an unavailable management inventory,
checks the truthful failure state and absence of Helm/preparation replay, then
performs the successful acceptance-only retry. Application
journeys and backup bytes here are explicitly synthetic fixture evidence, not
production restore tests or provider qualification. Temporary fixture commits
are confined to the test repository; the user's branch is never committed.

### Windows Helm lint investigation (30 November 2026)

One full local verification failed in the wrong-installation receipt case:
real Helm exited during lint, before the expected receipt rejection. The
stand-in discarded Helm's stdout, which can contain the actual lint error;
the assertion also omitted stdout when reporting an unexpected error. Both
diagnostic gaps are now covered. The stand-in retains both native output
streams and still fails immediately, releases its state lock and never retries
the command. A regression uses a failing synthetic native command to verify
those boundaries. This changes test diagnostics only, not deployment behavior.

The original lint cause remains unresolved. The first isolated retry was not
equivalent: sandbox access selected cached Helm 3.20.1, whereas the failing run
used installed Helm 3.20.2. With 3.20.2 explicitly selected, twelve concurrent
repetitions of the receipt case, sixty concurrent lints of fixed inputs and the
complete 33-case deployment-command suite passed. These reruns do not establish
why the original command failed. Full `verify-kubernetes.mjs` then passed with
the same installed Helm: 1,404 passed, four existing skips, plus 29 Linux
housekeeping tests and all local/production chart lint/render checks. The final
diagnostic regression, formatting, test-style, documentation-link and fresh
JavaScript/Rust audit checks also passed. This is local verification, not hosted
CI or production qualification. Original and follow-up logs are retained under
the Git-ignored `artifacts/desktop-tauri2-adjacent-review-20261130/` and
`artifacts/helm-lint-investigation-20261130/`. On recurrence, retain the exact
command, both output streams, Helm version and fixture inputs before cleanup;
do not suppress lint, retry a deployment, or change safety deadlines to pass.

### Bridge network admission and original observer evidence

`proxy-bridge-access.mjs` derives the four destinations from the installed proxy
environment and live Services. An additive NetworkPolicy selects only the
operation's separately labelled bridge and the existing isolated destination
role/target ports. Missing or partially known isolation, changed policy/Service
identity and changed ports stop admission. Open roles do not receive a policy,
which would otherwise isolate them. Policies use the existing intent, ownership
and UID-preconditioned cleanup path and are removed after bridge resources.
The public probe must reach `/readyz`, `/api/config` and `/` on the same serving
pool; execution readiness alone cannot authorize the switch.

The maintained `verify-proxy-bridge-network.mjs` gate uses its own pinned Kind
cluster, firewall-only policy engine and operation-owned output directory. It
must prove both real allow and deny cases and cleanup. Run it with `--kind`,
`--kubectl` and a new `--output` directory. It does not use an ambient kubeconfig
or modify the shared qualification cluster. Docker Desktop cgroup-v1 support is
a local fixture setting; production settings are unchanged.

The reviewed production adapter declares `observerLifecycle: durable-v1`.
Hosted production preparation rejects a legacy adapter. Its `observer-ready`
stage checks the original operation, PID/start ticks, open admission, unexpired
fixture and durable readiness before controller work/Helm updates. The shared
`deployment-observer.mjs` evidence helper saves every request's intent before
sending and complete response before credit. Terminal acceptance requires the
matching original receipts; a recording cannot replace a missing caller receipt.
The private observer uses the maintained cloud writer with a 15-second budget
shared by each upload and its possible read-only acknowledgement reconciliation.
It does not inherit the five-minute archive-upload allowance for every sample.

On controller failure, `settle-observer` stops admission and joins accepted
requests using existing bounds, uploads terminal/every-request evidence and
preserves the fixture. It does not delete data or qualify the failed rollout.
Settlement failures remain secondary to the original deployment error. Forced
process loss or uncertain persistence still blocks qualification. Historical
receipts are read with their original tooling, never upgraded into new evidence.

The staging actor's reviewed role includes NetworkPolicy operations under the
existing namespace bindings and matching admission restriction. An administrator
must install the reviewed role/policy before a fresh qualification; repository
edits do not imply that a live permission changed. Preserve production exclusions.

### PostgreSQL disconnects and restore ownership

Serving and restore pools discard a disconnected idle client. A later operation opens a new connection. An in-flight SQL error still reaches its caller and is never automatically replayed by this policy. If the serving process owns the shared serving-lock connection, or a restore coordinator owns its lock connection, losing it invalidates the process's authority. PostgreSQL releases the session lock on disconnect, so its owner logs a bounded diagnostic and exits immediately. Its replacement must pass the usual startup and restore gates before writing. The recording maintenance operator supplies its own connection. Its existing abort and settlement handler retains ownership on that path. Disruption budgets cannot prevent database restarts or node failures. The disposable managed-migration integration test terminates each kind of connection to verify both outcomes.
