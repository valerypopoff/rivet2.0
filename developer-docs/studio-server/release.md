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
3. Check the candidate's staging smoke results for both `ci-smoke` and
   `rivet-release-echo-v1`. Each should log a successful recording.
   Pick a low-traffic window and check `kubectl -n rivet get statefulsets` in
   production. Prefer four or fewer execution workers.
   If all seven are running, wait for demand to fall and the HPA to scale down.
   Announce a short control API and editor interruption. In **Review deployments**,
   `valerypopoff` approves `rivet-production` in the same run. A second dispatch
   starts staging over.
4. Confirm that production logged a successful `rivet-release-echo-v1` execution
   and recording, and that the candidate Helm revision is deployed and healthy.

## Pull request verification

The Studio API suite runs the release smoke. Deployment-only PRs run it
in `deploy-tooling` instead. Ordinary `develop` pushes skip it.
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

After each install or upgrade in either environment, the smoke test allows
five minutes for the public Gateway to serve the worker's `GET /readyz` and
the backend's read-only `GET /__rivet_auth/prompt` in the same pass. Route
synchronization can return a plain-text 500 or a 503 after Helm reports success. A JSON 500
from the application fails immediately. Sign-in and publication get one attempt.
A failed smoke after an upgrade triggers rollback.

**Production** rechecks the installed revision, takes a synchronous
[Cloud SQL backup](https://docs.cloud.google.com/sdk/gcloud/reference/sql/backups/create)
and runs `helm upgrade --atomic --wait --timeout 40m`. Its smoke checks
`/readyz`, sign-in, configuration and the workflow library. The final upgrade
also checks execution and recording. Production uses its existing
Kubernetes secrets. The chart's migration hook stays enabled. Same-schema
releases need one upgrade. Compatible schema expansions first prepare a
rollback revision using the installed images. Changes outside
the rollback window require a maintenance release.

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

Helm rolls back upgrade failures. A failed post-upgrade smoke rolls back to
the preceding revision. After interruption or a lost Actions result, check
`helm history rivet -n rivet` and `helm status rivet -n rivet` on the intended
production context before retrying. For a known native revision use
`helm rollback rivet REVISION -n rivet --wait --timeout 40m`. Supply
`RIVET_SMOKE_KEY` privately and verify with
`yarn node deploy/studio-server/smoke.mjs --base-url https://storyteller-rivet.litnet.com`.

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
