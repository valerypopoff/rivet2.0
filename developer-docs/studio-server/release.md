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
3. Check the staging smoke line for the published execution and its recording.
   Pick a low-traffic window and check `kubectl -n rivet get statefulsets` in
   production. Prefer four or fewer execution workers.
   If all seven are running, wait for demand to fall and the HPA to scale down.
   Announce a short control API and editor interruption. In **Review deployments**,
   `valerypopoff` approves `rivet-production` in the same run. A second dispatch
   starts staging over.
4. Check the production smoke line and Helm revision. Count a release only when
   the new production revision is deployed and healthy.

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
profile. A fresh database starts at
the predecessor image's own schema, even after a rollback. Only staging uploads and publishes
the echo fixture, calls it once per smoke and checks the matching recording.

After each install or upgrade in either environment, the smoke test allows
five minutes for the public Gateway to serve the worker's `GET /readyz` and
the backend's read-only `GET /__rivet_auth/prompt` in the same pass. Route
synchronization can return a plain-text 500 or a 503 after Helm reports success. A JSON 500
from the application fails immediately. Sign-in, publication and execution
each get one attempt. A failed smoke after an upgrade still triggers rollback.

**Production** rechecks the installed revision, takes a synchronous
[Cloud SQL backup](https://docs.cloud.google.com/sdk/gcloud/reference/sql/backups/create)
and runs `helm upgrade --atomic --wait --timeout 40m`. Its smoke checks
`/readyz`, sign-in, configuration and the workflow library. It creates no
project, publication, execution or recording. Production uses its existing
Kubernetes secrets. The chart's migration hook stays enabled. Same-schema
releases need one upgrade. Compatible schema expansions first prepare a
rollback revision using the installed images. Changes outside
the rollback window require a maintenance release.

### Production execution smoke

This check is still needed. Provision a dedicated, permanently published echo workflow
in production.
After each upgrade, call its public endpoint with a unique value, check the
returned value and verify a successful recording with the same correlation ID.
Keep it isolated from customer projects and external services. No secrets or
customer data should enter the payload. The smoke must never edit or publish
projects, or replay an execution after an ambiguous response. Until this is
implemented, only staging verifies workflow execution and recording.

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
overwrites the instance. Deploy the matching previous SHA and smoke before
resuming writes. Preserve object storage and encryption keys separately.

## Capacity

Production keeps [two to seven execution workers](runtime-autoscaling.md).
One may be unavailable during replacement. Proxy drain is 420 seconds.
The singleton control backend has a five-second preStop and 150-second grace.
Scheduled runs can start up to five minutes late. The editor restart test checks reconnect,
unsaved edits, execution and save. Staging has one worker and cannot certify
production capacity or 300-second request continuity.
