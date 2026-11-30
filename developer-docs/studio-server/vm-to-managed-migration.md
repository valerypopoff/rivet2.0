# VM local storage to managed PostgreSQL and S3 migration

> Historical reference (2026-11-29): the live SQLite/file backend and its upgrade UI have been retired. Use PostgreSQL and S3-compatible storage, including local PostgreSQL/MinIO. Only offline source-format readers and guarded import/recovery remain supported. See [the retirement record](local-storage-retirement.md).

The ten VM migration HTTP handlers and request schemas live in
`routes/vm-migration-http.ts`; `routes/app-settings.ts` installs their prefix
operator guard before registering handlers and supplies the existing 16 KiB
parser. Connection checks, maintenance, copying and recovery still belong to
`vm-migration-service.ts`. This is the same operation contract, not a separate
migration controller. See the [HTTP separation record](app-settings-http-separation-plan.md).

Terminal status (`precopy_complete`, `verified` or `failed`) is returned only
after the same background operation finishes its durable journal write and
releases its process-local ownership. A rename can expose the new record before
the directory sync finishes; that intermediate record must not enable review,
retry or resume while the owner still rejects those actions. Status reads wait
only when they observe a terminal record for the background operation that was
already running when the read began; they do not wait for the full copy or
verification while its recorded phase remains active. The managed integration
suite holds the terminal rename open to exercise this boundary with real
PostgreSQL import and verification. Its fixture awaits storage-backend
initialization and closure before advancing or cleaning up. Journal durability,
importer locks, target fencing and the existing migration deadlines remain unchanged.

## Restore a downloaded legacy backup into initialized Kubernetes

For a disposable destination, use **Settings → Storage → Restore legacy backup**.
This uploads the original gzip tar archive, validates its version-1
`rivet-browser-legacy-backup` manifest and source fingerprints, requires the exact
`RESTORE LEGACY BACKUP` confirmation, then pauses, replaces and exactly verifies
application state through the same importer described below. Prefer the untouched
archive; unpacking/repacking can change its integrity evidence and permissions.
The verified working copy normalizes an unambiguous older `active-release`
runtime layout automatically; the downloaded archive itself remains unchanged.

After a complete upload fails non-destructive validation, the UI exposes a danger
**Proceed anyway** button. This is explicit permission to bypass the original
manifest's content hash/source fingerprint, not permission to bypass archive
containment or storage ownership. The authenticated, same-origin
`POST /api/legacy-restore/proceed-anyway` binds approval to the operation UUID and
uploaded archive digest and durably records `integrityOverridden`. It waits for
the validator handoff, rechecks shutdown/admission under the coordinator lock,
and reruns preparation. It does not drain or delete anything by itself. Exact
`RESTORE LEGACY BACKUP` confirmation is still required after preparation.

An edited backup may omit workflow recordings or the entire `recordings` root;
override preparation creates an empty recordings root when absent. Other roots
and a valid v1 `backup.json` remain mandatory.

Override preparation also accepts a conventional `.`/`./` tar root directory
and excludes regular macOS `.DS_Store`/`._*` metadata files from extraction.
Their bytes and entry counts still consume the archive limits; duplicate,
set-ID, link, directory and traversal checks are not bypassed by metadata names.
The untouched-archive path stays strict. Do not include an extra enclosing folder.
Controlled archive-layout failures explain the remedy without leaking paths or
credentials; unknown post-override failures do not misleadingly ask for the original
archive again. The supervised edited-backup fixture includes macOS repacking.

Source-reader failures reuse the existing fixed local-upgrade diagnostic vocabulary
and validated opaque source reference, never raw messages, paths, nested causes
or parser excerpts. In particular, the decoded per-project/history bundle limit
is distinct from the 10 GiB archive upload limit. An integrity override does not
relax archive or application-data limits. Restore chooses a per-bundle decoded budget
from worker heap/available memory, up to 128 MiB, using the existing conservative
8× payload + 64 MiB working-set estimate within 75% of measured capacity.
An explicit `RIVET_LOCAL_METADATA_MAX_BUNDLE_MIB` remains a lower cap.
The selection is saved in the private operation payload and rechecked on every
worker start; import/retry cannot silently raise it. Ordinary legacy-to-SQLite
conversion retains its 32 MiB default. Oversized bundles fail before replacement.

Restore preparation, import and exact workflow verification iterate full project
payloads instead of retaining all project histories simultaneously. Only lightweight
identity/route headers are retained for cross-domain checks.
The memory tradeoff is an additional source-read pass during exact verification;
this is not a claim of faster restoration. Recording preparation
uses the existing authoritative bounded iterator, rejecting missing project owners,
duplicate run IDs, invalid artifact sizes/UTF-8 and gzip expansion before confirmation.
Settings collection establishes or reuses the existing decoded budget even when
called outside a larger source operation, including catalog-backed source rows.
Diagnostic classification tolerates throwing getters and exposes only validated
fixed reasons/references. None of these changes bypasses exact source fingerprints
or destructive confirmation.

The local App Settings candidate-import regression asserts the structured
`source-invalid-utf8` reason and its safe `settings`/`invalid-data` projection,
not incidental error-wrapper wording. Malformed source bytes must remain unchanged
and rejection must occur before even the candidate directory is created.
Its readback is limited to test-generated malformed settings bytes and carries
the repository's required `test-style: fixture-read` annotation. Run the full
root `yarn test:style` gate; the narrower Studio Server style gate does not check
this filesystem-read policy.

Operational exact verification compares PostgreSQL timestamp objects directly
as ISO values, preserving milliseconds. Converting them through `String(Date)`
would incorrectly reject ordinary Evaluation runs even after a correct import.
The shared managed and supervised restore fixtures retain fractional timestamps.

### Target-platform runtime preparation

Runtime tar buffering is checked against the selected decoded budget during
preparation and immediately before deletion, using a conservative header/padding
allowance. Reinstallation additionally reserves four source-tree allowances for
the candidate, npm cache and artifact margin. Upload size alone never certifies
memory or scratch capacity.

Portable JavaScript releases retain the existing byte-preserving path. A native
runtime release is instead reinstalled **before confirmation**, into a separate
`prepared-runtime/` child of the UUID-owned restore scratch. The existing runtime
npm installer is reused with `npm ci --omit=dev --ignore-scripts`; archive scripts,
`.npmrc` files, administrator credentials and application environment variables
are never passed to it. Public npm registry HTTPS access is required.
The backup's v2/v3 npm lockfile must match the manifest and installed root-package
versions and contain integrity-pinned public-registry artifacts, not file/git/link
or credential-bearing sources. `latest` in the manifest does not select today's
latest version: the original lock selects exact root and transitive versions.
Lifecycle build scripts are intentionally not executed; packages that depend on
them require separate compatibility verification. Private registries and unsupported
locks are rejected, and installation failures remain non-destructive. No package
is silently replaced with a newer version or omitted from the root package set.

Derived packages are validated using the existing candidate and confined-tree
validators. Both original and derived source fingerprints are retained; the
original working copy is not rewritten. The Node/platform identity is recorded
only in the encrypted operation payload. Confirmation rechecks original bytes,
derived bytes, capacity and platform identity. Destructive retries reuse the
prepared tree, with no repeat registry resolution. A deployment/runtime change
cannot silently re-certify an old native artifact. Cancellation terminates the
worker's private process group (or Windows child tree), including npm descendants,
before scratch cleanup. Target execution images must remain platform-compatible
with the control API image, as for ordinary managed runtime installations.

Traversal, duplicate entries,
escaping links, size/capacity, malformed application data, runtime preparation,
schema/deployment binding, destination permissions and drain checks are never
overridden. If one of those checks fails, restore still stops before deletion.
The override is not offered again for an already-overridden operation or an
incomplete upload. Cancel/upload again to change the archive or retry preparation.

If validation fails and the container launcher is restarted, it brings up the
restore UI after read-only schema/installation verification, without migrating
or seeding settings over the unfinished restore. Open the recovery URL printed
by the launcher to proceed/cancel. Do not delete the restore journal, private
launcher receipts or volumes to unblock startup. The existing service retains
responsibility for already accepted work and destructive retry/maintenance.
For interrupted destructive imports, private restart preparation accepts only a
closed import gate matching the encrypted restore's source/destination identities
and manifest. It leaves the gate closed, performs no schema/settings mutation and
does not grant that exception to an unrelated VM import or ordinary deployment.

The warning survives panel/server restarts. A fresh fingerprint of the actual
prepared source is captured and rechecked before deletion and through import;
exact destination verification compares that edited source, not the original
backup contents. No manifest or original uploaded archive is rewritten. A
full supervised PostgreSQL/MinIO fixture covers original restore followed by
modified restore with recordings removed, stale override rejection, typed
confirmation, exact verification and normal automatic restarts.

Projects, datasets, publication paths/history, recordings, supported operational
state and runtime libraries are restored. UI-defined environment variable names,
values and Browser permissions are included. Current database/S3 connections,
deployment keys and administrator access remain destination-owned. Shared OAuth
settings are preserved when the UI uses OAuth; otherwise source web-app OAuth
settings are restored. Endpoint
origins follow the new host; values containing old paths/URLs are not rewritten.
Imported schedules stay disabled. Copied native modules and ELF/PE/Mach-O runtime
binaries are never assumed portable; the prepared target installation above replaces them.
An ambiguous or incomplete runtime layout is rejected before replacement.
Verification and warmup suppress retention. After normal restart the restored
policies resume against original timestamps; already-expired history can be
removed by those policies. Do not rewrite timestamps to make an exact import look
new, or promise that restoration indefinitely pins all backed-up evidence.

The server, not the browser, owns accepted work. Opening the normal UI during
maintenance automatically displays recovery, including after a restart. The
dedicated `/?restore-legacy-backup` URL is optional, not a manual step in the
procedure. Cancellation is allowed during validation, while awaiting confirmation,
or after a non-destructive failure; confirmed replacement cannot be cancelled.
After deletion begins, failed operations remain in maintenance and expose
**Retry restore**. There is no automatic backup or merge of the current
destination. A failed/interrupted upload is cancelled and uploaded again.

Restore readiness probes and the authenticated supervisor restart request use
direct Node HTTP(S), not the process-wide outbound fetch/proxy dispatcher. A
restored proxy may be unreachable here, and its `noProxy` list need not contain
the destination's execution/Evaluation service names. Those user settings remain
unchanged for actual outbound calls. Coordination retains its deadlines (including
body reads), bounded 16 KiB replies, normal TLS validation and no-redirect behavior;
warmup requires HTTP 200 and a literal `restoreWarmup: true`, never standby readiness
alone. Retry from a verified `restarting` checkpoint warms consumers again without
clearing or importing application data a second time.

Only referenced installation-owned objects and registered application tables are
cleared. Unknown objects, unrelated tables and unproven historical S3 versions
remain untouched. Runtime-library archives are also retained because their fixed
bucket-global namespace and deterministic migration IDs cannot prove exclusive
ownership; the runtime catalog/active release still comes from the backup.
Missing artifacts, unsafe references, external dependencies,
insufficient permissions or an unconfirmed drain stop the operation. Existing
offline migration commands still require an empty destination; their checks are
not weakened to support restore.
Restore verifies the already-installed workflow schema and bucket; it never runs
the CLI's fresh-target schema migration from a serving pod. A schema mismatch
remains an error, requiring the normal deployment migration, not additional
restore permissions or a bypass of Kubernetes cutover checks.
Restore is unavailable when Helm's bootstrap storage location differs from the
authoritative settings; reconcile that configuration first rather than allowing
restore to adopt a different namespace. The catalog is bound to one Helm
namespace/release identity. Independent installations must not share its tables.

The chart enables managed restore with `legacyRestore.enabled`, a dedicated
single-backend scratch PVC (`64Gi` by default) and supervisor-owned restart
capability. Archives are limited to 10 GiB compressed/30 GiB declared expanded
content; extraction also checks actual fingerprints and capacity. The embedded
proxy streams the upload; external gateways must permit that route's upload size
and timeout. No broad Kubernetes RBAC or per-restore shell commands are needed.
The bodyless internal UI-auth subrequest must not enforce the inherited upload's
Content-Length against the general 100 MiB limit: that produced an auth 413 and
an outer nginx 500 for large local backups. Its limit is disabled only inside
the inaccessible internal auth location; the public route still enforces 10 GiB,
and ordinary API requests retain 100 MiB. Both VM HTTP/TLS edge listeners carry
the restore-specific limit. `verify-vm-nginx-tls.mjs` streams 101 MiB through both
listeners and checks authentication, internal-route isolation and size rejection.
The restore panel uses the shared response parser so outer HTML gateway failures
show their HTTP status and safe guidance, not raw HTML or a JSON-parser exception.
Receive deadlines are installed before Express dispatch: mounted routers rewrite
`req.url`, so classifying the upload after dispatch incorrectly applied the ordinary
two-minute body deadline to a slow archive upload. Restore-enabled servers allow
one hour for `POST /api/legacy-restore/upload` (including query strings); ordinary
bodies retain their two-minute deadline. The API error handler does not write a
second response after a deadline has already sent HTTP 408. The real HTTP/Express
regression in `legacy-restore-receive-deadline.test.ts` exercises this listener order,
slow uploads and non-upload method/path exclusions in the normal API test lane.
Runtime-library import and verification create their intermediate tar in that
owned restore scratch, not the pod's separate 1 GiB `/tmp`. Capacity must cover
the compressed upload, extracted roots and intermediate runtime tar together.
Preflight checks a conservative tar/PAX size allowance against remaining scratch
space before confirmation and again immediately before deletion; archive creation
rechecks it before writing. An undersized claim is rejected without replacement.
The existing importer still buffers runtime artifacts; archive limits are not a
promise that every backup fits a particular pod's memory or runtime-cache budget.

`test:migration-managed` builds the API and additionally starts its compiled
server/worker, the actual bundled editor executor and the backend supervisor
against the fixture's disposable PostgreSQL/MinIO. Execution and Evaluation API
peers use independent restart loops to exercise standby, warmup and normal
serving. Confirmation must reach completed and healthy normal generations without
manual finalization or fake drain/restart hooks. This is process-level deployment
evidence, not proof of Kubernetes scheduling, gateway policy or a user's archive.
The executor bundle must be built before running the fixture.
For faster restore-only feedback, use
`yarn workspace @valerypopoff/rivet-studio-server-api test:legacy-restore-managed`.
It uses the same disposable source/managed services and supervised restore test;
the full migration command remains the CI compatibility gate. Failure diagnostics
log the phase and fixed local failure categories, never arbitrary provider error
details or archive paths.
The fixture preserves an unreachable saved proxy, exempts only `127.0.0.1`, and
addresses peer probes by `localhost` (outside that exception). Both original and
edited-backup rounds must complete automatically and retain the exact proxy
settings. `legacy-restore-internal-http.test.ts` additionally covers stalled and
truncated bodies, oversized replies, malformed JSON, redirects and non-warmup
responses, without changing the outbound dispatcher.

Use an isolated actual-data rehearsal before a production restore. Unit/HTTP
fixtures and a successful synthetic import do not certify arbitrary Code nodes,
provider durability, native packages or a real Kubernetes rollout.

Actual-data check on 2026-10-13: the edited 170.5 MiB archive with recordings
removed prepared successfully in the Linux API image, imported 102 projects and
19 folders into disposable PostgreSQL/MinIO, and passed a separate exact verifier
(including 10 settings domains and the six Evaluation runs' fractional timestamps).
Pinned Sharp 0.35.3 produced a PNG and html-to-text converted a fixture after target
reinstallation. The original server mounts were read-only throughout; this is
not a live restore or Kubernetes/provider qualification. Windows preparation
regressions, Linux process-group cancellation, supervised original/edited restore
and the 11 headless restore-panel checks also passed.

The operational importer includes legacy `scheduled-runs.sqlite` when present.
It preserves definitions/history but disables every imported schedule and retires
queued/claimed work as cancelled and accepted work as interrupted. Verification
compares that deterministic safety transform; a missing table in an existing
schedule database is an error, not an empty domain. Review schedules in the
destination UI before enabling them. See [Scheduled runs](./scheduled-runs.md).

This is the implementation and safety contract for copying a filesystem-backed
single-host Rivet Server with legacy file metadata or a selected live SQLite
generation into a separate managed destination. The Settings ->
Migration tab can test a destination, pause the source, run the importer,
verify it, and record a separate deployment review. **It does not route traffic to Kubernetes or change the VM's active
Storage setting.** Local-to-managed activation through the Storage tab/API is
blocked: local files must first migrate to SQLite; selected-SQLite transfer uses
the migration wizard or offline adapter below, not a blind storage selector. Existing managed
installations remain configurable. This importer copies to a separate
destination; it is not an exemption from the source activation policy.

Migration needs no deployment opt-in or migration-enable environment variable.
The former `RIVET_VM_MIGRATION_ENABLED` setting is ignored, including a retained
value of `0`. Use the existing `RIVET_SERVER_UI_AUTH_MODE=key` or `oauth` login:
`none` mode and trusted-client bypass
cannot authorize migration, including status and source inventory reads, even
if they allow ordinary Settings access.
State-changing migration requests require the signed-in UI session and the
same-origin migration-intent header. Availability and action admission share the
same source/topology checks; status reports the specific reason when the source
is unsupported rather than suggesting an enablement flag. The supervisor supplies
the editor-coordination capability automatically in supported combined deployments;
it is not a user opt-in. The separate offline CLI remains an operator
tool and needs access-controlled source mounts and credentials.

## Source and destination

The CLI and browser read a selected validated `sqlite-live` generation when local-metadata control is
configured. The browser requires that the running selection and boot revision
match the durable transition journal; unfinished local-upgrade phases remain unavailable.
After the local storage upgrade, retained legacy
files are not the live authority and must never be supplied to this CLI as a substitute
for a SQLite export. Do not remove or bypass the control configuration to unlock
browser workflow.

For the legacy importer, the source must still be in legacy filesystem storage mode. It is the VM's workflow
root, recording-bundle root, app-data root, and runtime-library root. Preserve
all four together in a backup before beginning.
In that mode Rivet's workflow, Evaluation, health, recording and App Settings
state is file-backed, even if the Storage UI has a local Docker PostgreSQL
option configured for a future managed-storage switch. Do not assume an
unrelated database in the local PostgreSQL container is migrated by this tool;
inspect and back it up separately.
The target is a separate, initially offline managed PostgreSQL database and S3
bucket/prefix. Never point the copy at an active Rivet installation or at the
same database that serves the source VM. The tool reads destination connection
details from explicit `RIVET_MIGRATION_TARGET_*` variables, not the source
Storage setting. It does not modify the VM's active setting. The first copy
requires empty PostgreSQL application tables and empty workflow and
runtime-library S3 namespaces. A partial retry is accepted only for the same
source roots and destination location; a PostgreSQL advisory lock rejects a
second concurrent importer.

The tool copies folder topology; exact draft project and dataset bytes;
publication settings, visible endpoint status (including legacy
`unpublished_changes`), endpoint access and publication version; active endpoint
and web-app snapshots; published-version history (including stars and
comments); web-app IDs and email allowlists; recording metadata and replay
artifacts; Evaluation library, imports, runs, recordings and dataset snapshots;
LLM Profile health rows; runtime-library active package set and artifact; and
the encrypted App Settings domains. The destination deployment-storage row is
the one deliberate transformation: it names the managed PostgreSQL and S3
destination while retaining the other source storage settings. LLM Profile
health rows from the old schema may lack `project_id`; the importer uses the
embedded identity's project ID without rewriting the source file. SQLite
recording indexes and project stats are derived state, not independently
copied. Deleted Evaluation project tombstones have no managed counterpart: PostgreSQL workflow
foreign keys prevent writes to a deleted project instead. Plugin package trees
are per-pod reconstructible caches, not durable managed state; app logs, VM
Docker metadata, browser-local data, and external secrets are outside this
migration.

## Offline live SQLite source

Use a maintenance window. Back up the complete local-metadata control root and
selected generation (catalog, settings, immutable objects and operational SQLite
databases), along with the original app-data root containing the migration
barrier. Retained pre-upgrade workflow files are not an up-to-date backup.

Stop **both** source API and executor processes and keep the managed destination
offline. Run the CLI in a separate operator process/container with the source
mounts and the same source settings decryption key when applicable. Keep the four
original roots in `RIVET_WORKFLOWS_MIGRATION_SOURCE_ROOT`,
`RIVET_MIGRATION_SOURCE_APP_DATA_ROOT`, `RIVET_MIGRATION_SOURCE_RECORDINGS_ROOT`,
`RIVET_MIGRATION_SOURCE_RUNTIME_LIBRARIES_ROOT` unchanged: they identify the selected generation,
but workflow/recording/runtime contents come from that generation, not those old
roots. Set `RIVET_MIGRATION_SOURCE_LOCAL_METADATA_CONTROL_ROOT` to its absolute
control path (the normal `RIVET_LOCAL_METADATA_CONTROL_ROOT` is also recognized).
Supply the destination `RIVET_MIGRATION_TARGET_*` configuration described below.

After independently confirming all source writers/runs have stopped, set
`RIVET_MIGRATION_SOURCE_STOPPED=1` and `RIVET_MIGRATION_SOURCE_QUIESCED=1`, then run:

```sh
yarn workspace @valerypopoff/rivet-studio-server-api workflow-storage:freeze-source
yarn workspace @valerypopoff/rivet-studio-server-api workflow-storage:migrate
yarn workspace @valerypopoff/rivet-studio-server-api workflow-storage:verify
```

`freeze-source` creates/validates the durable maintenance barrier; these flags
are operator acknowledgements, not automatic process shutdown. Only validated
`sqlite-live` generations are accepted. Control/generation directories and the
barrier must be real, non-symlink paths. Copy and verify use read-only SQLite
handles, bind the destination gate to the selected generation, compare logical
database snapshots before/after, and fail if the selector or source changed.
Every copy/verification pass requires both stopped-source acknowledgements, not
only barrier creation; the original app-data directory must also be non-symlink.
Publication histories, settings, Evaluation/health/schedule state and the active
runtime release are preserved (schedules retain the safety transform above).
Recordings are decoded within bounded memory and uploaded using managed
compression; they are not expanded into temporary disk trees. A failed copy can
be retried against the same frozen source/destination. Native pre-copy is not
supported.

Only after verification and deployment review should operators start the
destination and route traffic to it. Keep the source stopped/paused. If abandoning
the transfer, invalidate the destination serving gate before clearing the source
maintenance barrier and restarting source writers. This adapter does not switch
the source's Storage setting. The browser-assisted flow below uses a supervised
write fence instead of the CLI's stopped-process acknowledgements.

## Browser-assisted sequence

Use this path only on the combined-backend, single-host source with local artifacts
and either legacy file metadata or a validated live SQLite generation. The
authenticated Settings -> Migration tab is unavailable to replicated Kubernetes
pods or a source already using managed workflow storage. It collects the same
destination connection details listed below, plus the destination App Settings
encryption key. Those secrets remain in the open browser tab and the migration
child process's environment only; status files and HTTP status responses contain
no target credentials. Close the settings tab after the run and use a secured
browser and HTTPS. The destination must be separate and its API/execution pods
must remain stopped; the checkbox is an operator assertion, not a distributed
lock.

First back up the four source roots and record the published routes and access
policies. For SQLite, also back up the complete selected generation and control
root: those are the current authority, not the retained workflow/recording trees.
The UI requires its read-only **Inspect source** action before maintenance. It reports project, folder,
recording-bundle and saved-settings counts, and highlights Code and Read File
nodes for portability review. It intentionally does not claim to prove that
arbitrary Code nodes, plugins or external integrations work in Kubernetes;
the frozen importer performs the authoritative structural validation. Test
PostgreSQL and S3 independently in the wizard; editing either connection
resets only its own passed test. Controls are disabled while an action or background
job is running, so a successful connection test cannot certify credentials edited
in flight. Status polling is sequential and discards older responses superseded by
an action refresh. The API checks PostgreSQL DDL/read/write permission using a
table created inside a rolled-back transaction, then writes,
reads, then deletes disposable objects in the workflow and runtime-library S3
namespaces. The test creates the configured bucket if missing, matching the
managed importer's first-install behavior. A passed test does not prove the destination is empty or that the
Kubernetes deployment has the same encryption key; the importer and deployment
rehearsal verify those separately. Check native runtime-library compatibility
before affirming that checkbox.
The object-storage preflight uses the same client configuration and timeouts as
managed workflow storage; it does not silently test a different transport.
For AWS S3, bucket creation supplies the configured location constraint outside
`us-east-1`; custom S3-compatible endpoints keep their provider-specific bucket
creation request unchanged.

### SQLite wizard path

The wizard inspects the selected catalog and draft artifacts through read-only
handles. Counts use SQL, not recording-payload reads or publication-history
materialization. There is no online pre-copy step for SQLite. Test both target
connections, confirm the destination is offline and runtime compatibility, then
**Enter maintenance mode**. The supervised API remains reachable for status and
recovery while data routes, editor runs, scheduled runs, settings writes, catalog
writes and retention are fenced and existing work drains.

The persistent maintenance marker has a migration-owner ID. Local storage upgrade
controls cannot change selection or remove that marker; both UI workflows serialize
control entry before any asynchronous fence change. Copy admission requires the
drain to be quiet and passes the exact barrier ID to the read-only importer. This
is an internal supervision capability, not a new operator environment opt-in and
not a claim that the API process was stopped. Offline `freeze-source` still requires
both stopped-process acknowledgements. Out-of-band host writers remain the
operator's responsibility.

**Copy and verify all data**, deployment review, interrupted-job recovery and
abandon/resume use the same selected-generation identity as the native adapter.
The manifest compares logical catalog/settings/operational databases before and
after each pass. Compressed recordings stay unexpanded on disk. A failed final
copy can retry only the same destination and source identity. The destination
gate must close before the VM's barrier is removed; restart the backend before
serving again. A browser reload does not resume writes: durable status survives,
but destination secrets must be re-entered. Once the destination accepts writes,
returning to the VM requires coordinated recovery, not this pre-cutover resume.

The sequence below describes optional online pre-copy for **legacy sources only**;
SQLite proceeds directly to maintenance and the final copy.

Runtime-library migration archives only the installed `current/` release.
Relative npm symlinks are supported only when their targets are inside that
release; links to siblings elsewhere in the library root, dangling links,
symlinked source/release roots, and non-regular entries block migration.
Filesystem permission errors are not interpreted as an empty installation.
The frozen fingerprint includes runtime-library permissions as well as content,
so an executable-bit change cannot silently pass verification. Re-run frozen
verification for checkpoints created before this stricter fingerprint; do not
carry an old verified report forward. Native-package OS/architecture/Node ABI
compatibility still requires the separate operator review.

Before maintenance, **Pre-copy content** stages the current draft,
published-version and web-app project/dataset bytes, plus completed recording
artifacts, under the separate
`rivet-vm-migration-staging/<source identity>/` S3 namespace. Objects are
content-addressed and read back by hash. This step leaves the VM serving;
concurrent edits can cause a pre-copy attempt to fail or make a staged version
obsolete. Retry safely before entering maintenance. The frozen importer uses a
staged object only when its SHA-256 matches the _current_ source bytes, copies
it server-side into the managed workflow namespace, and otherwise uploads the
current bytes. Active or incomplete recordings, Evaluations, App Settings and runtime-library
artifacts still transfer during the frozen phase. Staging objects are not
execution authority and remain outside managed reconciliation; retain them
through the rollback window, then clean that dedicated namespace after the
operator accepts cutover. The matching CLI command is
`yarn studio-server:workflow-storage:precopy`.
The durable pre-copy job records a credential-free destination identity. If
the target database or object-storage location changes, the UI requires a new
pre-copy and the server refuses to start the frozen copy against the stale
pre-copy identity.

Enter maintenance mode. The API creates a persistent marker in the source
app-data root, rejects new data requests with 503, rejects new WebSocket
upgrades, drains HTTP and web-app action runs, and flushes recording writes.
The co-located editor executor receives `RIVET_VM_MIGRATION_CONTROL_ROOT`
pointing to the API's app-data mount (its ordinary `RIVET_APP_DATA_ROOT` remains
private) and creates a per-run lease **before** checking the marker;
maintenance waits for all editor leases and for any runtime-library
job using its in-memory runner state, without creating runtime-library scratch
directories during the frozen review. It also waits for previously admitted API requests. A crash leaves the
marker in place so restart stays paused; recording retention and derived index
repair remain disabled before storage startup can touch the source, and runtime-library
startup reconciliation is skipped so it cannot rewrite that source tree. A stale editor lease after an executor
crash must be investigated manually; do not delete it until the process is
confirmed dead. Host-level file writers and other Rivet installations sharing
the source mounts are outside this barrier and must be stopped separately.
Maintenance entry, interrupted-job acknowledgement, exit, and copy admission
are serialized, so concurrent operator requests cannot resume writes while a
job marker is changing or a copy is starting.

Once the status says the source is quiet, confirm that the destination pods are
offline and click Copy and verify all data. One background child runs the
existing retryable importer followed by a separate verify child. The status is
durable but secrets are not; after a crash it reports interrupted. Inspect the
VM and confirm the old importer child has stopped, acknowledge that fact in the
UI, then re-enter credentials to retry against the same offline target. The
server deliberately refuses a retry or maintenance exit while a previous job
is still marked copying or verifying.
After exact verification, the durable job status includes a redacted count and
domain checklist for the compared projects, routes, recordings, Evaluations,
runtime libraries, and App Settings. An append-only per-item receipt records
completed folder, project and recording imports with source hashes. A retry
still compares actual destination bytes and rows; receipts never authorize an
import. The report contains no connection strings
or secrets and distinguishes storage/routing comparisons from functional graph
execution, which requires a controlled rehearsal.
The importer creates `rivet_vm_migration_gate` before importing any managed
state. A source with an unfinished gate cannot start a managed API, including
an execution replica, or run the Kubernetes schema-migration Job. Only the
separate exact-verification pass marks the gate verified. Existing managed
installations without this gate retain their normal startup behavior. The
gate is a protection against accidental early startup, not a replacement for
the operator's requirement to keep the destination offline during copy.
Every later verify pass, including deployment review, first closes an already
verified gate under the importer lock. It reopens the gate only after the full
comparison passes. If the source or target has drifted, a failed recheck leaves
the destination unable to start, even if an earlier report said verified. A
verification command pointed at different source roots cannot close the
rightful target because the gate also checks the source identity.
The importer initializes only the managed schema and read/write stores. It
does not start recording retention, managed reconciliation or stale-upload
cleanup, or even construct the hosted Evaluation worker, regardless of ambient
serving-API feature flags. A long copy must not mutate the destination from
its own maintenance timer. The verifier also rejects destination hosted-
Evaluation scheduler rows, web-app action ledger rows, and managed-maintenance
leases. Filesystem mode has no corresponding durable scheduler or action ledger
to import; those rows indicate an occupied or prematurely started target.
The backend uses a single migration mode contract: copy migrates the schema,
verify checks it without DDL, and neither mode starts serving-time background
tasks, regardless of the source VM's normal schema-mode environment setting.
Replicated API pods check the gate with the bootstrap PostgreSQL connection
before App Settings initialization, which could otherwise seed missing rows
in an incomplete destination. They check again after loading authoritative
storage settings before workflow initialization.
The final copier binds a SHA-256 manifest of the owned workflow tree,
recording bundles, saved settings, operational SQLite files and runtime-library
tree to that target gate after filesystem journal recovery. Copy retries must
match the same manifest. The verify pass compares it before reading the target
and again immediately before opening the gate; a direct host edit during the
frozen window therefore leaves the target closed. Derived recording indexes
and the migration job/status files are excluded because the copier itself can
update them. This guard supplements, but does not replace, stopping all
out-of-band source writers. Derived per-project stats sidecars are excluded
because recording/tree queries may rebuild them during the comparison.
The tool never automatically retries a possibly side-effectful operation. A
verified status is **not** deployment approval or a traffic cutover. Rehearse
the exact Kubernetes release through private routing and controlled inputs
against an isolated clone of the verified database and object namespace. Keep
the real cutover target offline: rehearsal writes (recordings, Evaluation runs,
health and runtime status) would otherwise make exact equality fail. The
Deployment review action requires the
operator to affirm backups, matching deployment settings, functional checks,
external dependencies, and the post-write rollback boundary. It reruns exact
comparison and the frozen-source manifest check against the same target before
recording a timestamped review. Admission returns HTTP 202 after durably recording
the verifying phase; the child comparison runs in the background instead of keeping
an HTTP request open through a multi-gigabyte scan. Status polling reports completion
or failure, and concurrent review/copy/resume actions are rejected while it runs.
The durable job returns to verifying while the
recheck runs; a crash is reported as interrupted, and a failed review is
recorded as failed rather than leaving an obsolete verified status in the UI.
All detached migration jobs share an error boundary: if completion/failure status
cannot be persisted, the last durable active phase remains for interrupted-job
recovery and the API does not crash or expose upstream credentials in its logs.
The server attempts to close the target gate again if the recheck fails before
the child can do so, and warns explicitly if closure cannot be confirmed.
This is an operator attestation, not an
automatic proof of DNS, secrets or third-party behavior. DevOps redirects
traffic separately. Keep the VM paused and preserve its data and backups until
the target is accepted. To resume the VM after a final copy, first stop the
destination pods and re-enter/test its credentials. The UI closes the
destination PostgreSQL startup gate before removing the source maintenance
marker; if the target is unreachable, the VM stays paused rather than leaving
a stale, serveable copy. This also applies to a failed final copy, even when
pre-copy was skipped, because a verify child might have opened the gate before
crashing. The durable job records whether final copy started so a failed
pre-copy is not confused with this rollback boundary. A later attempt after
VM writes resume needs a fresh target database and object namespace (or a
separately reviewed target reset); the old frozen-source manifest prevents
merging new writes into that partial copy. Restart the backend before normal
VM serving, because process-local run admission has been drained.
If source validation fails before the importer creates the destination gate,
there is no migrated state to close; the resume path checks for the gate under
the importer lock and permits the VM to resume only in that case. A verified
or pre-copied job without its gate is inconsistent and cannot be resumed
automatically.

## Offline CLI sequence

1. Make a recoverable backup of all four source roots, the source PostgreSQL
   volume if it contains other application data, and the destination before
   reuse. Record the exact image version, configuration, route slugs, endpoint
   access, and published URL probes. Keep the VM serving from its original
   filesystem until the destination has passed verification.
   Prefer running the importer against a consistent frozen copy of the four
   roots: it may recover unfinished filesystem journals and rebuild the
   derived recording index. Migration-specific index initialization disables
   retention cleanup, so importing cannot delete old recording bundles from
   that copy.
2. Stop new HTTP/WebSocket graph runs, editor saves, publication changes,
   Evaluation jobs, and recording writes; drain the API and executor, and keep
   them stopped throughout the final copy and verification. Stop destination
   API/execution pods as well. The two acknowledgement variables below are
   operator assertions, **not** a process-enforced distributed lock.
3. Configure the source roots with
   `RIVET_WORKFLOWS_MIGRATION_SOURCE_ROOT`,
   `RIVET_MIGRATION_SOURCE_APP_DATA_ROOT`,
   `RIVET_MIGRATION_SOURCE_RECORDINGS_ROOT`, and
   `RIVET_MIGRATION_SOURCE_RUNTIME_LIBRARIES_ROOT`. Configure the separate
   destination using `RIVET_MIGRATION_TARGET_DATABASE_URL`,
   which must explicitly name the PostgreSQL host and database,
   `RIVET_MIGRATION_TARGET_DATABASE_SSL_MODE` (`disable`, `require`, or
   `verify-full`), `RIVET_MIGRATION_TARGET_S3_BUCKET`,
   `RIVET_MIGRATION_TARGET_S3_ENDPOINT` (empty for AWS),
   `RIVET_MIGRATION_TARGET_S3_REGION`, `RIVET_MIGRATION_TARGET_S3_PREFIX`,
   `RIVET_MIGRATION_TARGET_S3_FORCE_PATH_STYLE` (`true` or `false`),
   `RIVET_MIGRATION_TARGET_S3_ACCESS_KEY_ID`, and
   `RIVET_MIGRATION_TARGET_S3_SECRET_ACCESS_KEY`. Set
   `RIVET_MIGRATION_TARGET_SETTINGS_ENCRYPTION_KEY` to the **same** key that the
   destination Kubernetes deployment will use for encrypted App Settings.
   Supply secrets through a secure process environment, not command-line
   arguments or a committed dotenv file.
   The importer prints the number of projects, recording bundles, and saved
   App Settings domains found before it initializes the target. The count
   includes a legacy `web-app-routes.json` as the public-route domain. Compare these
   with the VM's inventory. An empty workflow root is rejected unless
   `RIVET_MIGRATION_ALLOW_EMPTY_SOURCE=1` is explicitly set. A source with no
   saved App Settings is rejected unless
   `RIVET_MIGRATION_ALLOW_DEFAULT_APP_SETTINGS=1` is explicitly set. Use these
   overrides only after confirming that the installation is genuinely empty
   or uses entirely default settings, respectively.
4. If installed runtime libraries are present, first verify that source and
   target use compatible OS, CPU architecture, Node ABI, and image/package
   runtime. Only then set `RIVET_MIGRATION_RUNTIME_PLATFORM_ACK=1`. Native
   modules copied from an incompatible VM will not become usable merely
   because their artifact checksum matches. Reconcile the old
   `active-release` layout on the VM before freezing the copy; the importer
   refuses a legacy or manifest-inconsistent runtime-library tree.
5. With the destination offline but the source still live, set
   `RIVET_MIGRATION_TARGET_OFFLINE=1` and run
   `yarn studio-server:workflow-storage:precopy` using the same roots and
   credentials. It stages current project content; it does not certify a
   final source snapshot. A retry rechecks staged hashes. The target gate
   prevents API startup from this point until exact verification completes.
6. Set `RIVET_MIGRATION_SOURCE_QUIESCED=1` and
   `RIVET_MIGRATION_TARGET_OFFLINE=1`, then run
   `yarn studio-server:workflow-storage:migrate` on a host that can read the
   source roots and reach both managed services. The importer may be retried
   against an interrupted partial copy: matching existing projects/rows are
   accepted, mismatches and extra target state fail. It does not delete source
   data. Do not start destination serving pods during a retry.
7. Run `yarn workspace @valerypopoff/rivet-studio-server-api run workflow-storage:verify`
   with the same configuration while the source remains frozen. This reads
   target objects and rows and compares actual project, dataset, publication,
   web-app, recording, Evaluation, health, settings and runtime-library state,
   not only counts. It also resolves every imported published and latest
   endpoint, published web-app route, and web-app access policy through the
   managed execution read path without running arbitrary production graphs.
   The verify path uses schema and bucket health checks instead of creating
   them.
8. Perform a separate deployment rehearsal with the exact target image,
   settings encryption key, PostgreSQL, bucket, region and prefix. Check the
   project tree, edited drafts, endpoint and web-app URLs/access policy,
   historical recording replay and input search, Evaluations, runtime-library
   execution and cross-project calls. Verify the Kubernetes migration Job
   accepts the already-populated settings row and reports no Helm/Vault drift.
   Only then route traffic to Kubernetes; keep the VM data and backups intact
   for rollback. Before lifting VM maintenance for a pre-write rollback, stop
   all destination pods and close the destination gate through the migration
   UI; the source remains paused if this safety step fails. Once Kubernetes has
   accepted writes, returning to the old VM requires a coordinated restore or
   reverse migration, not simply lifting its fence. A Storage-tab switch on the VM is **not** the recommended
   production cutover because it cannot atomically coordinate the two running
   topologies.

## Failure and limits

The copier refuses a missing or duplicate project ID, missing published
snapshot, corrupt history metadata, incomplete recording bundle (including
missing, non-regular or unreadable replay artifacts), unknown App Settings JSON domain,
extra target project/folder/settings domain, mismatched existing row, or
mismatched artifact. Recording artifacts are checked before target copy starts.
It fails closed; it never guesses or rewires project identities.
Object uploads may precede a failed metadata transaction, so a failed attempt
can leave unreferenced target objects. Preserve them for diagnosis; use the
managed reconciliation/audit path after a successful cutover, not blind bucket
deletion. Verification proves a frozen source equals the target at the time of
comparison; it cannot prove that the source stayed frozen if another process
ignores the operator stop procedure. It also cannot prove third-party S3 or
PostgreSQL durability after the check, external DNS/TLS, or native-library
runtime compatibility. Real PostgreSQL+S3 and Kubernetes rehearsal remain
release requirements; unit/build checks alone are insufficient. The disposable
local PostgreSQL+MinIO copy/retry/verify fixture is
`yarn workspace @valerypopoff/rivet-studio-server-api run test:migration-managed`;
it is not a substitute for a rehearsal using the production VM snapshot and
the actual managed provider credentials.

The VM-to-managed source wizard (not **Restore legacy backup** into an initialized
Kubernetes installation) still depends on the operator to keep destination pods
offline, use matching deployment secrets, and conduct the Kubernetes release
rehearsal. There is no one-click or atomic cross-cluster traffic cutover.
The initialized-Kubernetes restore path owns its own fencing, import, verification
and supervised restart and does not require manually scaling pods or running CLI
migration commands after upload/confirmation.

The disposable integration fixture also exercises the supervised SQLite UI
service: source inspection, pause/drain, native copy, asynchronous final review,
concurrent-action rejection and destination-gate closure before source resume.
The browser regression suite covers legacy/SQLite wizard admission, connection-test
field locking, asynchronous review, stale status responses and unauthorized sessions:
`PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe vm-migration.spec.ts`
(set `PLAYWRIGHT_BASE_URL` to the running Studio Server or preview when needed).
