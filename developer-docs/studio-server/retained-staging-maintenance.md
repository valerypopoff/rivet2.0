# Failed retained-staging upgrade maintenance

Owner: Studio Server deployment tooling. This staging-only procedure preserves
the failed qualification, production, shared Gateway and original evidence.
It does not authorize or start another release.

## Provenance

The provider records private metadata after fixture preparation and after work
settles: row hashes, project/revision relationships, blob references and object
identities. It does not record credentials, row values or event bodies. Reads
use a repeatable-read, read-only PostgreSQL transaction. Collection runs only
on the isolated staging fixture, never on production endpoint execution.

Database blob references are normalized with the installation's storage
prefix before comparison with object keys. Web-app action ownership is derived
from its saved app and revision without exposing the user's identity scope;
event completion rows use their root project. Frontend objects introduced by
an upgrade must match the hashes, compressed sizes and checksums rebuilt from
the exact owned web image. A matching key prefix alone is not ownership proof.

Each snapshot is bounded by 2 MiB, 50,000 total rows, 10,000 rows per table,
20,000 objects and 90 seconds. Incomplete/repeated pages fail closed. Missing
provenance disables this maintenance procedure, not an otherwise good rollout.
Capture failure returns unavailable without another journal mutation; absence
of a complete receipt cannot grant cleanup authority.
Unknown nonempty tables, foreign projects, unacknowledged fixture writes,
changed configuration and unaccounted objects also stop maintenance.

Namespace mutation receipts outlive deleted fixtures so lost responses can be
recovered safely. Retained acquisition carries their known request IDs only
from the verified, clean predecessor, including its project/folder deletions.
Each complete metadata snapshot prunes that history to the receipts still in
the database. Unknown IDs still stop maintenance; malformed history or more
than 10,000 IDs disables optional recovery metadata rather than blocking a
release. This does not delete or shorten the database's receipt retention.

The coordinator preserves the two files separately in the existing private
evidence store. The journal records their hashes. Inspection fetches only the
four original receipts and these two files, without scanning the mixed actor
archive. Fresh private installations establish an origin that verified idle
reuse carries forward. Older installations retain the existing separately
reviewed manual recovery path.

## Procedure

Use the reviewed checkout, approved staging settings and staging kubeconfig.
All output files must be new private files. Add `--token-stdin` for a private
credential pipe if needed; never put a credential in command arguments.

1. Create a read-only plan:

   ```powershell
   yarn node deploy/studio-server/scripts/maintain-retained-staging.mjs --mode inspect --run RUN/ATTEMPT --settings PRIVATE_SETTINGS --kubeconfig PRIVATE_KUBECONFIG --bucket PRIVATE_EVIDENCE_BUCKET --output PRIVATE_PLAN
   ```

2. Obtain the staging administrator's separate approval. Save an approval
   document with `kind: "retained-failed-upgrade-reset-v1"`, the plan's exact
   `scope` and `provenance` objects, `approved: true`, and ISO `startsAt` and
   `expiresAt` values no more than 90 minutes apart. The document records an
   actual authorization; creating it does not substitute for authorization.
   Generic rollout/spending approval is insufficient.

3. Execute the scoped reset:

   ```powershell
   yarn node deploy/studio-server/scripts/maintain-retained-staging.mjs --mode execute --run RUN/ATTEMPT --settings PRIVATE_SETTINGS --kubeconfig PRIVATE_KUBECONFIG --bucket PRIVATE_EVIDENCE_BUCKET --plan PRIVATE_PLAN --approval PRIVATE_APPROVAL --output PRIVATE_RESULT
   ```

4. Independently verify closure before preparing another release:

   ```powershell
   yarn node deploy/studio-server/scripts/maintain-retained-staging.mjs --mode verify --run RUN/ATTEMPT --settings PRIVATE_SETTINGS --kubeconfig PRIVATE_KUBECONFIG --bucket PRIVATE_EVIDENCE_BUCKET --plan PRIVATE_PLAN --output PRIVATE_VERIFICATION
   ```

Inspection and verification reject Kubernetes writes at their transport
boundary. Execute reproduces the plan before creating a separate maintenance
journal. It withdraws only staging routes, stops the autoscaler, uses the
existing retirement CLI to drain owners, and rechecks data and identities.
Every destructive request has a prior durable intent and UID/resource-version
guard. Physical disks, attachments and network children must be gone before
the retained record and original lock are removed. No forced finalizer or
zero-grace deletion is used.

The plan binds the observed Helm release name, and the maintenance journal
inherits that name instead of assuming `rivet-qualification`. Existing plans
without this binding must be inspected again before execution.

Optional `--baseline` and `--settled` supply the original downloaded files;
their journal hashes must still match. Changed counts are not automatically
accepted. Only a known namespace receipt's explicit expiry can explain its
removal. This version does not infer recording or event retention from a lower
count: unexplained data changes require inspection.

## Interruptions and qualification

Waits, cloud inventory requests and their response bodies share the original
bounded deadline; per-request timeouts do not extend it. A restarted execute command reads the same
journal, immutable scope and approval. It can observe a committed namespace
deletion or lock release whose reply was lost. An intent without an observable
effect stays unconfirmed. Owner changes, incomplete inventories, residual
disks and expired approval preserve quarantine.

Regression tests: `retained-staging-maintenance.test.mjs` and
`staging-data-provenance.test.mjs`, plus existing retained-state and cleanup
tests. The real Linux lifecycle and first supported hosted maintenance run
remain qualification gates. Unit receipts are not deployment evidence.

The connected disposable Kind lifecycle also exercises this maintenance engine
against real API objects, PostgreSQL and MinIO, including an interrupted
namespace deletion and independent local-volume absence. Its ConfigMap lock
and local-path volumes are explicit substitutes, not proof of Cloud Storage
lock or GKE CSI cleanup. The published and unpublished proof validators both
require that recovery result before accepting the scenario.

The compact CI fixture now performs explicitly authorized writer preparation
before capturing its reset baseline or creating a deletion approval. It uses
the same drain as maintenance, records the exact owner incarnations, and
verifies them before and after the frozen inventory. The real reset repeats
that read-only owner verification around its final data check. Unsupported
older retirement results, changed owners and data drift stop deletion; no
existing plan digest, approval or historical snapshot is rewritten.

The frozen proof is stored with the original data provenance and copied into
the inspected plan and maintenance journal. Its hash is part of the approved
provenance. Inspection observes the same owners around the data read; execution
requires the original binding before drainage and immediately before the
namespace DELETE. A restart inside an unchanged Pod is an owner replacement,
not permission to retire that process under the old snapshot. Missing old proof
requires separate inspection/recovery; it is never backfilled from live owners.

New compact evidence uses `retained-lifecycle-v2` and requires the writer
settlement proof. The public mismatch diagnostic is limited to table names,
counts and hashes; it never contains row values or object keys. This is a
stronger validation contract for new releases, not retroactive qualification
of a failed or older build.
