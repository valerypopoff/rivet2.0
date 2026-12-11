# CI simplification plan

The [release guide](release.md) covers routine deployments. The new pipeline
is implemented locally. No production release has used it yet. On December 12,
2026, GitHub required a PR and the Actions `build` check on main. The production
environment required `valerypopoff` and allowed that account to review its own
dispatch. Production was still revision 103. Its public route targeted
`rivet-rivet-proxy` and the live inventory contained no bridge.

## Implemented phases 1–3

- Four qualification workflows now expose only `workflow_call`. They have no
  active callers. Their code stays frozen until the release threshold. Build
  selects the active checks through [one classifier](../../scripts/ci/ci-change-policy.mjs).
- Both staging revisions use one profile. The old chart at
  `acec7e447a42cffebb04c186f2573e6109f270b1` requires its suspended controller for
  one worker. Its replacement uses a fixed 1–1 HPA in `rivet-staging-app` only.
  Both render one proxy, web, backend and execution pod, one execution CPU and
  4 GiB of execution memory, a five-second preStop and 150 seconds of grace.
  The proxy inherits those limits. Staging uses ten seconds of minimum readiness.
  The 15-minute staging and 40-minute production Helm limits are separate.
  Both jobs have a 90-minute ceiling. Check live state after cancellation,
  especially if an atomic rollback reaches that deadline.
- Staging recreates all release data, credentials, support workloads and Helm
  revisions. The namespace and administrator-owned role persist. This limits CI
  writes to the installation and avoids cluster-wide namespace creation rights.
  The existing admission policy requires `standard-rwo` for **all** staging PVCs.
- Only staging writes projects or executes the published smoke. Production smoke
  signs in and reads configuration and the library. Its failed smoke rolls back
  application resources. Restore a failed migration manually from the backup.
- The two jobs share the same workflow revision and pass the candidate digests,
  predecessor SHA, Helm revision and workflow run ID directly. They use the
  `rivet-release-${{ github.repository }}` lock. There is no custom GitHub
  deployment status write or cross-run promotion lookup.

## Activation

The scoped access changes below were applied and read back on December 12, 2026.
The new workflow still needs to merge to main before it can authenticate.
The former workflow has lost provider access. The four production Kubernetes
secrets already existed. Never copy, rotate or overwrite them during deployment.

1. In project `unstructured-448515`, pool `rivet-release`, provider `github-main`,
   the `assertion.workflow_ref` condition names `deploy-studio-server.yml` on
   main. Retain repository
   ID `1182394363`, owner ID `5064630`, main ref and the two environment subjects.
   Keep the environment variables `RIVET_GOOGLE_WORKLOAD_IDENTITY_PROVIDER` and
   `RIVET_GOOGLE_SERVICE_ACCOUNT` scoped to their existing environments.
2. In `wartime-storyteller`, on **rivet-staging** in `europe-central2`, review
   [staging access](../../deploy/studio-server/installations/staging-access.yaml)
   and the [temporary route grant](../../deploy/studio-server/installations/first-staging-route-access.yaml).
   The `rivet-staging-isolation-bindings` admission policy permits the exact
   coordinator User and named Role in each of these two namespaces.
   The existing coordinator clause was extended only for these pairs. All
   ClusterRole restrictions remain. Both manifests are administrator-owned.
   The temporary grant permits get and
   patch on only the two old HTTPRoutes. The workflow detaches their old Gateway
   parents after the fresh predecessor is ready. It leaves old compute and data
   intact through observation.
3. The staging coordinator already has production Helm record read access.
   Keep it read-only. The production job checks bridge resources before backup.
   The production account `rivet-release-deployer@wartime-storyteller.iam.gserviceaccount.com`
   has the `rivetProductionBackup` role for
   [Cloud SQL backup creation and listing](https://docs.cloud.google.com/sql/docs/postgres/iam-permissions)
   (`cloudsql.backupRuns.create`, `cloudsql.backupRuns.list`) with an
   [instance condition](https://docs.cloud.google.com/sql/docs/postgres/iam-conditions)
   restricted to `projects/wartime-storyteller/instances/rivet-and-support-db`
   and its backup resources. Exclude restore and delete. Retain its existing
   instance lookup for waiting on the operation.
4. Access reviews confirmed staging can manage the new workloads and PVCs and
   patch the two named routes. It cannot delete namespaces, patch other old
   routes or delete old Deployments. Server dry runs accepted the support
   manifests, the predecessor, the native baseline and the candidate chart
   with existing image references. The real Actions token exchange, backup
   operation and first rollout still need a hosted run. The optional gauge is
   described in [runtime autoscaling](runtime-autoscaling.md). Neither job
   needs Secret Manager.

## Phase 4: First release

### Preflight, read-only

From a checkout with `gh`, Git origin access, `gcloud`, the GKE auth plugin,
`kubectl`, Helm 3 and Node 24, set `GITHUB_REPOSITORY=valerypopoff/rivet2.0`
and run the following for the first merged candidate.

```sh
yarn node deploy/studio-server/deploy.mjs --environment production --sha "$SHA" --preflight
yarn node deploy/studio-server/deploy.mjs --environment staging --sha "$SHA" --preflight
```

The local checks render the planned charts without applying resources.
Keep files under `artifacts/ci-simplification/$SHA/<environment>/` private.

Compare the rendered manifests with `helm get values rivet -n rivet --all` from
production revision 103. The new values file replaces the prior overrides.
Check the following differences before the first rollout.

- `vault.enabled` is off unless the live release actually has it on.
- `requestContinuity.enabled` becomes false. That is intended.
- `replicaCount` and autoscaling minimums match the live release. Omitted
  fields fall through to chart defaults.
- `workflowSchema.migrationJob.enabled` is true. The captured revision had the
  hook disabled. The new release turns it back on deliberately.
- Workloads, services and route targets in `rivet` must be free of bridge
  references, including generated `-pc-<hash>` names.

GitHub already requires a green PR summary and production review. The script
checks the exact SHA's Build and Build Images results before staging.

### Order

1. Dispatch the workflow on main with only the SHA. Staging runs first.
   Investigate quota or scheduling failures before changing timeouts.
2. Read the staging smoke line. It must include the published execution and
   its recording.
3. Announce the control-backend restart. The first production upgrade also
   switches execution from `OnDelete` to `RollingUpdate` and rolls the long-drain
   proxies. In-flight published requests can be cut once, for this upgrade only.
4. Approve production in the same run. The job takes the backup, then upgrades.
5. Watch `helm status rivet -n rivet`. Do not start a second run while a Helm
   operation is pending.

The first production run still performs `nativeBaseline()` because revision 103
is `OnDelete`. That extra upgrade uses the new chart with the current images
and establishes a revision Helm can roll back to. Staging has already done the
same upgrade against disposable data.

## Phase 5: Remove the cutover code

After the first production deploy is `deployed` and its smoke passed:

- Delete the route-detach block that names `rivet-staging-main-7d030b114`.
  Confirm the two retained routes are detached. Remove the temporary route
  Role, binding and its specific admission exception.
- Split `nativeBaseline()`. Keep the schema-window check: a candidate whose
  rollback floor is above the installed schema still refuses, and a schema
  expansion still widens the installed read window before the migration hook.
  Delete the branch that exists only to switch `OnDelete` to `RollingUpdate`.
  Once production is `mode: simple` and `RollingUpdate`, a same-schema release
  is one Helm upgrade.
- Lower the production job timeout only if a measured deploy, including the
  420-second proxy drain and a full execution roll, fits with margin. Do not
  lower the production Helm timeout ahead of that measurement.

## Phase 6: Delete the frozen system

Wait for two or three successful, distinct production releases through
`deploy-studio-server.yml`. Never count preflight, retries or staging-only runs.

Follow imports from the running entry points before deleting files. The
execution autoscaler image imports `release-operation-journal.mjs`,
`release-operation-state.mjs`, `read-concurrently.mjs`, and
`kubernetes-response-error.mjs`. Keep that closure.

Remove the following after that review.

- the four workflows unhooked in Phase 1, plus
  `studio-server-finalize-tooling.yml`, `studio-server-actor-recovery.yml`,
  `studio-server-kubernetes-adapters.yml`, `studio-server-ha-scenario.yml`,
  and `studio-server-source-contracts.yml`
- qualification, retained staging, proxy-bridge, and HA-gate scripts under
  `deploy/studio-server/scripts/`, except the autoscaler closure
- `requestContinuity` and the proxy-bridge chart branches, including
  `overlays/gke-proxy-continuity.yaml` and `overlays/managed-release-gate.yaml`
- the qualification images and the staging janitor

Then remove those paths from `check-ci-workflows.mjs`'s frozen list. Update
`release.md` so it no longer tells operators to keep the legacy workflows.

`studio-server-ha-scenario.yml` is not kept as a nightly job. Lease behavior
stays covered by the existing API tests. A nightly cluster job would be a
second pipeline.


## Acceptance

- The retired release buttons are absent on main. Each deployment has one SHA.
- A healthy staging run includes a fresh database, the real predecessor,
  migration, candidate and recorded published execution. Measure it on GKE.
- A normal same-schema production run takes one backup, upgrades once, and
  checks the authenticated application without publishing a fixture.
- Record distinct successful production SHA and run links before deletion.
  Preserve the autoscaler runtime dependency closure through retirement.
