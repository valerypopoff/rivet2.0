# Studio Server releases

## Ship one commit

1. Merge a green PR to `main`. The [main ruleset](https://github.com/valerypopoff/rivet2.0/rules/29329084)
   requires the GitHub Actions `build` summary. Wait for **Build** and **Build Images**
   on the merged SHA. Every main push builds and scans all four images. Verify
   that `studio-server-images-<sha>` contains `images.json`.
2. Review the [preflight](#read-only-preflight) for changes to infrastructure,
   storage or deployment policy. In **Actions → Deploy Studio Server → Run workflow**,
   select `main` and paste the full lowercase SHA. The jobs use separate
   [deployment identities](kubernetes.md#hosted-release-access).
3. Check that staging passed the editor availability check and recorded
   successful runs of both `ci-smoke` and `rivet-release-echo-v1`.
   Pick a low-traffic window and check `kubectl -n rivet get statefulsets` in
   production. Prefer four or fewer execution workers.
   If all seven are running, wait for demand to fall and the HPA to scale down.
   Allow room for one temporary backend during replacement. In **Review deployments**,
   `valerypopoff` approves `rivet-production` in the same run. A second dispatch
   starts staging over.
4. Confirm that Helm deployed the candidate revision and the final production
   smoke Job passed. The Job verifies the `rivet-release-echo-v1` execution and
   recording. Check the deployment log for public access warnings.

## Storage prerequisites

Staging and production use PostgreSQL and S3-compatible object storage.
Keep the Helm schema migration hook enabled.

For a self-hosted server that still uses files or SQLite, complete the
[offline transfer and verification](server-stack.md#upgrading-older-installations)
with the documented older revision before installing current images.
The [desktop Evaluations import](../EVALUATIONS.md#desktop-upgrades) runs in
the desktop app and has no server deployment step.

### Schema compatibility

Read the candidate's [migration definitions](../../packages/studio-server-api/src/routes/workflows/managed/schema-migrations.ts)
and [chart defaults](../../deploy/studio-server/helm/values.yaml) together.

- `CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION` is the migration target. Both
  ordinary `workflowSchema.compatibility` bounds must equal that target.
  The migration Job always requires the exact target.
- `MINIMUM_ROLLBACK_COMPATIBLE_MANAGED_WORKFLOW_SCHEMA_VERSION` is the
  oldest predecessor reader that can safely serve data written by the
  candidate. It does not select an image or authorize rollback by itself.
  Check the actual predecessor and candidate digests, release manifest and
  [supported transitions](../../deploy/studio-server/scripts/lib/schema-compatibility-probe.mjs).
  Only a qualified expansion can widen the serving window.
- If a reader is incompatible or unidentified, stop the rolling upgrade.
  Plan a maintenance release. Drain accepted work, stop older readers and
  maintenance processes, and verify a matching metadata and object backup.
  Additive SQL can still change how readers interpret stored data or which
  blobs cleanup must protect. See [recording handoffs](recording-durability.md#activation-and-rollback)
  and [recovery](#failure-and-recovery).

## Pull request verification

The managed integration job checks the compiled server entry points, runs
the migration against PostgreSQL and exercises storage and recording
statistics. The shared Build workflow also tests the app and audits its
Rust dependencies when those files change. Ordinary `develop` pushes skip
these checks and the release smoke.

The Studio API suite runs the release smoke. Deployment-only PRs run it
in `deploy-tooling` instead.
The test starts separate control and execution APIs with disposable
PostgreSQL and MinIO. It isolates deployment settings and mounts published
workflows at `/smoke-workflows` so the client must discover the path from
`/api/config`. It checks both recording histories and verifies that the
library stays unchanged after staging setup.

To reproduce it locally with Docker running and the workspace installed, run
`yarn build:runtime`, `yarn workspace @valerypopoff/rivet2-evaluations run build`, then
`yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/release-smoke.test.ts`.

The test simulates gateway routing and uses the checkout for all requests.
The release still has to upgrade the installed version on staging, pass both
probes through the public Gateway and obtain approval before production.

After editing release scripts, run `yarn node scripts/ci/verify-repository-policy.mjs`
to catch undeclared names that Node may provide as globals during tests.
Run `yarn node --test deploy/studio-server/deploy.test.mjs deploy/studio-server/smoke.test.mjs`
with Helm 3 available. These tests run the bundled Job command against a loopback
server and simulate Kubernetes status changes and public edge failures.
They do not require cluster access.

## Read-only preflight

Set `SHA` to the full merged commit, use a clean checkout and authenticate
`gh`, Git, `gcloud` and the GKE auth plugin. Use Node 24, Helm 3 and
`kubectl`. These checks use the operator's identity. They render both
environments locally without applying resources.

```sh
export GITHUB_REPOSITORY=valerypopoff/rivet2.0
yarn node deploy/studio-server/deploy.mjs --environment production --sha "$SHA" --preflight
yarn node deploy/studio-server/deploy.mjs --environment staging --sha "$SHA" --preflight
```

Compare the installed and candidate selectors, secret references, migration
hooks, resource requests and autoscaling limits. Keep the rendered files
under `artifacts/ci-simplification/$SHA/` private.

## What runs

The workflow serializes releases and pins both jobs to the dispatch commit.
Staging resolves the latest successful result for each required main build of
the requested SHA. A newer pending or failed result blocks it. The candidate
uses the chart and `installations/production.values.yaml` archived together
from that SHA and four scanned image digests from `images.json`. Only the
predecessor uses the installed release's computed values. Staging applies its
isolated storage, credentials, single replicas, smaller CPU and shorter drains
to each revision, so new chart defaults and shared settings reach both candidates.
Staging passes that manifest and the installed production SHA and Helm revision
directly to the production job. A changed predecessor requires fresh staging.

**Staging** rebuilds the application, Helm history, PostgreSQL, MinIO, PVCs and
credentials inside the dedicated `rivet-staging-app` namespace. Only its access
boundary and shared Gateway persist. It applies the staging disk class to both
the installed chart's storage key and the candidate's `maintenanceStorage` key.
It runs the installed chart and images first, then upgrades with the same small
profile. A fresh database starts at the predecessor image's own schema, even
after a rollback. The predecessor publishes `ci-smoke.rivet-project` and keeps
its project ID and publication version in memory. Every upgrade must preserve
that publication, execute it and return a valid recording. A missing or
changed publication fails staging without repair. The candidate also runs
the production check below before approval.

During each staging upgrade the runner signs in and reads `/api/config`
through the public Gateway once a second, with one request in flight and a
five-second timeout. It checks before and after the change too. A failed read
blocks promotion even if the subsequent smoke passes. The staging Gateway
checks `/__rivet_auth/prompt` so replacement of its single execution worker
does not take the editor route offline. Production keeps its worker health check.

Staging runs its smoke tests through the public Gateway. Both environments
allow five minutes for the worker's `GET /readyz` and the backend's read-only
`GET /__rivet_auth/prompt` to pass together. The worker must return JSON
with `ok: true` and the prompt must return nonempty HTML. Both require
HTTP 200. Route synchronization can return a plain-text 500 or a 503 after
Helm reports success. A JSON 500 from the application fails immediately.
Sign-in and publication get one attempt.

**Production** rechecks the installed revision, takes a synchronous
[Cloud SQL backup](https://docs.cloud.google.com/sdk/gcloud/reference/sql/backups/create)
and runs `helm upgrade --atomic --wait --timeout 40m`. After each upgrade
a temporary Job checks readiness, sign-in, configuration and the workflow
library through `http://rivet-rivet-proxy` in the `rivet` namespace.
The final upgrade also checks execution and recording. The chart's migration
hook stays enabled. Same-schema releases need one upgrade.
Compatible schema expansions first prepare a rollback revision using the
installed images. Changes outside the rollback window require a maintenance release.

The runner bundles the same [smoke client](../../deploy/studio-server/smoke.mjs)
and fixtures from the workflow checkout before backup. The Job uses Node in
the staged API image pinned by digest, including for the rollback baseline.
It reads `RIVET_KEY` from `rivet-shared-key` via `secretKeyRef`. The key stays
in the cluster. The Job has no service account token and a 12-minute deadline.

The runner names the Job before submitting it once. If the creation reply
is lost, it looks up that name and tracks the Job by UID. It retries status
reads for up to 13 minutes. Only a `Complete=True` condition passes the check.
Missing logs after confirmed success only produce a warning. Kubernetes
retains completed Jobs for 15 minutes so the runner can recover their results.

After the final Job passes, the runner checks both public readiness paths
without credentials, with a five-second timeout and redirects disabled.
These checks only emit warnings. An edge rejection can be specific to the
runner, and the in-cluster smoke does not establish external availability.
If a warning appears, verify the public site from a user network and check
the gateway or Cloudflare events using the logged path and Ray ID when present.

### Editor availability

Before replacing the singleton, [the deploy command](../../deploy/studio-server/editor-handoff.mjs)
starts a temporary Kubernetes Job from the installed backend template. This
keeps the current image and schema compatibility window, including on a
schema expansion. The temporary pod joins the existing API and executor
Services as HA ordinal 1. It uses disposable scratch storage with managed
maintenance, reference recovery and the runtime library job worker disabled.
Only ordinal 0 mounts the maintenance volume.

The upgrade waits up to five minutes for the temporary backend to become
Ready. It stays available through Helm's atomic rollback if the upgrade fails.
The runner checks that ordinal 0 is Ready and has no deletion timestamp.
A terminating pod can still report Ready after it stops receiving Service
traffic. Once that check passes, the runner drains and removes the Job
before testing the replacement.

Each backend can use its full 150-second termination grace period.
WebSocket sessions can reconnect and in-process editor runs
can still end when their original pod exits. The staging check samples
authenticated HTTP availability and cannot guarantee session continuity.

### Production execution smoke

The release client calls `POST <publishedWorkflowsBasePath>/-/release-echo`
with a random `smoke-<UUID>` input. The execution worker runs the
[bundled two-node graph](../../packages/studio-server-api/src/routes/workflows/release-echo.json)
through normal published execution admission, processing and recording. The
dedicated route requires the shared bearer key and cannot resolve a customer
endpoint. It makes no external calls and needs no project setup or cleanup.
Only the candidate must serve this route. The installed images may predate it.

The client checks the exact output, then uses the control API to find a
successful published run with the response's correlation ID and the expected
workflow and graph. Within 60 seconds it must download a version 1 recording
whose final `done` event contains the same typed output, including when the
recorder stores the string by reference.

Both probes retry reads. An execution POST gets one retry only when Rivet
explicitly rejects it before dispatch with HTTP 429, `PublishedExecutionAdmissionError`,
`execution_capacity_exceeded` and a `Retry-After` of 1–5 seconds. The client
waits that long and sends the same input. A generic 429, timeout or lost
response stops the check. Inspect the deployment and recording history
before starting another run if the outcome is uncertain.

Synthetic recordings use their own workflow ID (`rivet-release-echo-v1`).
They appear in all-workflow history and follow normal retention. The worker
rejects the probe before execution with HTTP 409
if recording is disabled or `RIVET_RECORDINGS_MAX_TOTAL_BYTES` is positive.
A shared byte cap could evict customer history. Check the deployment policy
before retrying.

To run one new check manually, supply `RIVET_SMOKE_KEY` privately and run
`yarn node deploy/studio-server/smoke.mjs --base-url https://storyteller-rivet.litnet.com --echo`.
Omit `--echo` for read-only recovery checks on older images. The `--seed` option
is restricted to disposable staging and loopback.

## Failure and recovery

Helm rolls back upgrade failures. After an upgrade the runner rolls back to
the preceding revision if the staging smoke fails or the production Job fails,
disappears, is replaced or cannot be verified. If the runner could not retrieve
the logs, use the Job name printed in Actions to inspect the result before
cleanup. Run `kubectl -n rivet describe job/<smoke-job-name>` and
`kubectl -n rivet logs job/<smoke-job-name>` in the production context.

Recovery never depends on starting another copy of a failed candidate.
This emergency rollback and manual Helm operations
can interrupt the editor. After interruption or a lost Actions result, check
`helm history rivet -n rivet` and `helm status rivet -n rivet` on the intended
production context before retrying. For a known native revision use
`helm rollback rivet REVISION -n rivet --wait --timeout 40m`. Supply
`RIVET_SMOKE_KEY` privately and verify with
`yarn node deploy/studio-server/smoke.mjs --base-url https://storyteller-rivet.litnet.com`.

If a run stopped during the handoff, inspect `kubectl -n rivet get job rivet-rivet-ha-backend-editor`
and `kubectl -n rivet get pod rivet-rivet-ha-backend-0`. A new run cannot take
over an existing Job. If both the upgrade and cleanup failed, the run reports
both errors. Restore the primary first if needed. Once the original deploy
has stopped and the primary is Ready with no `Terminating` status, remove
a leftover Job with
`kubectl -n rivet delete job rivet-rivet-ha-backend-editor --cascade=foreground`.
The Job also expires automatically after 95 minutes in production and 45
minutes in staging, with five minutes for inspection after it finishes.

**Helm cannot undo a database migration.** If recovery requires a restore,
stop writers and agree on the outage with the owners of every database on
`rivet-and-support-db`. Locate the backup by the run's logged ID or SHA/run/attempt
description with `gcloud sql backups list --instance rivet-and-support-db --project wartime-storyteller`.
A [manual restore](https://docs.cloud.google.com/sdk/gcloud/reference/sql/backups/restore)
overwrites the instance. Select a revision compatible with the restored
schema. Images predating the echo endpoint cannot pass candidate staging.
For those images use the matching known Helm revision and the read-only
smoke above. Verify recovery before resuming writes. Preserve object storage
and encryption keys separately.

## Capacity

Production keeps [two to seven execution workers](runtime-autoscaling.md).
One may be unavailable during replacement. Proxy drain is 420 seconds.
The singleton control backend has a five-second preStop and 150-second grace.
Scheduled runs can start up to five minutes late. The editor restart test checks reconnect,
unsaved edits, execution and save. Staging has one worker and cannot certify
production capacity or 300-second request continuity.
