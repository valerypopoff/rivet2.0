# Move an existing installation to PostgreSQL and S3

Choose the procedure that matches your source. A running file or SQLite
installation must be exported with its previous working release or copied
offline. Keep the original data, software, settings encryption key and a
recoverable backup until you have verified the destination. Never point new
server images directly at the old data directory.

## Restore a downloaded legacy backup into initialized Kubernetes

The same restore panel is available on the [supported server stack](server-stack.md).
This operation replaces data in the selected installation. Confirm the destination,
back up any state you need to keep and allow for upload, extraction and recovery
space. The input must be an original version-1 Rivet browser backup. Arbitrary
volume snapshots and SQLite database files cannot be uploaded here.

Open **Settings → Storage → Restore legacy backup**.
Upload the original gzip tar archive. The server validates its version-1
`rivet-browser-legacy-backup` manifest and source fingerprints, requires the exact
`RESTORE LEGACY BACKUP` confirmation, then pauses, replaces and exactly verifies
application state through the same importer described below. Prefer the untouched
archive; unpacking/repacking can change its integrity evidence and permissions.

After validation, review the selected installation, import counts, integrity
warnings and replacement scope before confirming. The server drains active
work, imports the data, verifies it and restarts. If a restore stops partway,
preserve its scratch storage and recovery checkpoint. Follow the
[installation recovery procedure](server-stack.md#ownership-startup-and-recovery)
before accepting writes.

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

## Offline CLI sequence

The [importer](../../packages/studio-server-api/src/scripts/migrate-workflow-storage.ts)
has separate paths for old filesystem roots and a selected SQLite generation.
The source and target acknowledgements below are assertions by the operator.
They cannot stop another writer. Rehearse on an isolated copy first.

Back up all source roots and the target, including configuration, route names,
endpoint access and keys. Use an independent copy of the source. Recovery of
unfinished journals or rebuilding a derived recording index may modify it.
Drain HTTP and WebSocket runs, saves, publications, evaluation jobs and
recording writes. Stop source API and executor processes for the final copy
and verification. Keep destination API and execution processes offline.

### Environment

The target is a separate, initially offline managed PostgreSQL database and S3
bucket/prefix. Never point the copy at an active Rivet installation or at the
same database that serves the source VM. The tool reads destination connection
details from explicit `RIVET_MIGRATION_TARGET_*` variables, not the source
Storage setting. It does not modify the VM's active setting. The first copy
requires empty PostgreSQL application tables and empty workflow and
runtime-library S3 namespaces. A partial retry is accepted only for the same
source roots and destination location. A PostgreSQL advisory lock rejects a
second concurrent importer.

Configure the source roots with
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
destination installation will use for encrypted App Settings.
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

### File-backed source

Check the OS, CPU, Node ABI and package runtime before setting
`RIVET_MIGRATION_RUNTIME_PLATFORM_ACK=1` for installed libraries. Resolve a
legacy or inconsistent runtime layout on the old installation before freezing
the source. Optional `yarn studio-server:workflow-storage:precopy` stages project
content while the destination is offline. It cannot verify the final copy.

Once the source is quiescent and the destination offline, set
`RIVET_MIGRATION_SOURCE_QUIESCED=1` and `RIVET_MIGRATION_TARGET_OFFLINE=1`.
Run both commands with the same roots, credentials and destination.

```sh
yarn studio-server:workflow-storage:migrate
yarn studio-server:workflow-storage:verify
```

## Offline live SQLite source

Use an intact selected generation and set `RIVET_MIGRATION_TARGET_OFFLINE=1`
after confirming that the destination is stopped. Skip file pre-copy.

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
Supply the destination `RIVET_MIGRATION_TARGET_*` configuration described above.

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
runtime release are preserved.
Recordings are decoded within bounded memory and uploaded using managed
compression; they are not expanded into temporary disk trees. A failed copy can
be retried against the same frozen source/destination. Native pre-copy is not
supported.

The operational importer includes legacy `scheduled-runs.sqlite` when present.
It preserves definitions/history but disables every imported schedule and retires
queued/claimed work as cancelled and accepted work as interrupted. Verification
compares that deterministic safety transform; a missing table in an existing
schedule database is an error, not an empty domain. Review schedules in the
destination UI before enabling them. See [Scheduled runs](./scheduled-runs.md).

## Verify and cut over

Compare inventory, drafts, datasets, publication versions and access, web apps,
settings, recordings, Evaluations and installed libraries. The verifier checks
stored data and route resolution. Separately test the intended image, keys,
schema, replay and user-facing routes before switching traffic.

Keep the original installation stopped. For a failed import, preserve both
copies, logs and any target objects. Only retry against the same frozen source
and target after resolving the cause. Never reconcile by deleting a shared
bucket. Before restoring source writes, isolate the destination and follow the
original release's recovery procedure. Once the destination has accepted
writes, returning to the old installation requires coordinated recovery.

The managed integration fixture is
`yarn workspace @valerypopoff/rivet-studio-server-api run test:migration-managed`.
Use disposable storage for it.
