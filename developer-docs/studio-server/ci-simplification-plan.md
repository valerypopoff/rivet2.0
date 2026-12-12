# CI simplification plan

The [release guide](release.md) covers routine deployments. Two distinct
SHAs have passed production smoke through the simplified workflow. The
native chart now replaces the old rollout and scaling templates.

## Implemented phases 1–3

- Build selects the active checks through [one classifier](../../scripts/ci/ci-change-policy.mjs).
  PRs own the applicable test suites. Main reuses the result only for a
  [matching merge tree](ci-performance.md#branch-verification).
- Both staging revisions use one profile with a fixed 1–1 HPA in `rivet-staging-app`.
  Both render one proxy, web, backend and execution pod, one execution CPU and
  4 GiB of execution memory, a five-second preStop and 150 seconds of grace.
  The proxy inherits those limits. Staging uses ten seconds of minimum readiness.
  The 15-minute staging and 40-minute production Helm limits are separate.
  Staging has a 90-minute job ceiling. Production allows 180 minutes for
  the backup, optional schema expansion, candidate upgrade and potential rollback.
  Check live state after cancellation before retrying.
- Staging recreates all release data, credentials, support workloads and Helm
  revisions. The namespace and administrator-owned role persist. This limits CI
  writes to the installation and avoids cluster-wide namespace creation rights.
  The existing admission policy requires `standard-rwo` for **all** staging PVCs.
  MinIO and its bucket initializer run as the image's non-root user. The pod's
  `fsGroup: 101` lets both write to a new, root-owned disk. Check the image's
  group and bucket creation on a fresh volume when changing its digest.
- Only staging writes projects or executes the published smoke. Production smoke
  signs in and reads configuration and the library. Its failed smoke rolls back
  application resources. Restore a failed migration manually from the backup.
- The two jobs share the same workflow revision and pass the candidate digests,
  predecessor SHA, Helm revision and workflow run ID directly. They use the
  `rivet-release-${{ github.repository }}` lock. There is no custom GitHub
  deployment status write or cross-run promotion lookup.

## Activation

The scoped access changes below were applied and read back on December 12, 2026.
The former workflow has lost provider access. The four production Kubernetes
secrets already existed. Never copy, rotate or overwrite them during deployment.

1. Both GitHub environments use Workload Identity Federation in `wartime-storyteller`.
   Set the environment variable `RIVET_GOOGLE_WORKLOAD_IDENTITY_PROVIDER` to
   `projects/530337102725/locations/global/workloadIdentityPools/rivet-release/providers/github-main`.
   The provider accepts GitHub's issuer, repository ID `1182394363`, owner ID
   `5064630`, ref `refs/heads/main` and workflow ref
   `valerypopoff/rivet2.0/.github/workflows/deploy-studio-server.yml@refs/heads/main`.
   Map `google.subject` to `assertion.sub`. Restrict the provider to the two
   `repo:valerypopoff/rivet2.0:environment:<environment>` subjects. Grant each
   subject `roles/iam.workloadIdentityUser` only on its own service account.
   Set `RIVET_GOOGLE_SERVICE_ACCOUNT` separately in each environment.
   - `rivet-managed-staging` uses `rivet-staging-coordinator@wartime-storyteller.iam.gserviceaccount.com`.
   - `rivet-production` uses `rivet-release-deployer@wartime-storyteller.iam.gserviceaccount.com`.
2. In `wartime-storyteller`, cluster `rivet-staging` in `europe-central2`, keep
   the administrator-owned [staging access](../../deploy/studio-server/installations/staging-access.yaml).
   The coordinator uses `roles/container.clusterViewer` for cluster discovery.
   The `rivet-staging-isolation-scope` and `rivet-staging-isolation-storage`
   policies must match its email. `rivet-staging-isolation-bindings` permits
   the named `rivet-release-ci` binding to the same Role in `rivet-staging-app`.
3. On `rivet-cluster`, the coordinator reads the predecessor through
   `rivet-qualification-helm-observer` in `rivet`. This grants `get` and `list`
   on **all Secrets in that namespace** because Helm stores its revisions in
   Secrets. Keep it read-only. The production job rechecks the predecessor before backup.
   The production account `rivet-release-deployer@wartime-storyteller.iam.gserviceaccount.com`
   has the `rivetProductionBackup` role for
   [Cloud SQL backup creation and listing](https://docs.cloud.google.com/sql/docs/postgres/iam-permissions)
   (`cloudsql.backupRuns.create`, `cloudsql.backupRuns.list`) with an
   [instance condition](https://docs.cloud.google.com/sql/docs/postgres/iam-conditions)
   restricted to `projects/wartime-storyteller/instances/rivet-and-support-db`
   and its backup resources. Exclude restore and delete. Retain its existing
   instance lookup for waiting on the operation.
4. Both GitHub environments authenticate through the main workflow. The
   production environment requires `valerypopoff`. The active main rulesets
   require a PR and the GitHub Actions `build` check, with empty bypass lists.

### Identity migration and second release

On December 12, 2026, [run 48955501488](https://github.com/valerypopoff/rivet2.0/actions/runs/48955501488)
deployed [9cf1f629f](https://github.com/valerypopoff/rivet2.0/commit/9cf1f629f0935c56299fd076165259affce7161f)
using the new provider in both jobs. Staging installed the predecessor and
upgraded to revision 2. Both published executions and their recordings passed.
Production completed Cloud SQL backup `1797066658859`, installed revision 106
with the same four image digests, and passed readiness, sign-in, configuration
and library checks. The jobs took 5m 57s and 8m 57s respectively.

After both jobs passed, the old provider and coordinator lost their grants
in the destination project and clusters. Google marked the former staging
project `unstructured-448515` for deletion and disabled billing on December 12.
The old qualification janitor's immutable settings mention the former
coordinator. Its runtime account is `rivet-staging-reader` in `wartime-storyteller`.
Use the access configuration above for current deployments.

For future identity changes, keep the existing path working until both jobs
pass. Check the actual provider and account in each job's authentication step
before revoking previous access. A local preflight uses the operator's identity.

## Phase 4: First release

[Run 48912589568, attempt 3](https://github.com/valerypopoff/rivet2.0/actions/runs/48912589568/attempts/3)
deployed [8175af8c8](https://github.com/valerypopoff/rivet2.0/commit/8175af8c82175c8c82a604421b0f118c09a29054)
on December 12, 2026. Staging took 6m 10s. Its predecessor, rollback baseline
and candidate all passed published execution and recording checks. Production
completed Cloud SQL backup `1797040563839` and installed two healthy revisions.

| Revision | Result                                            | Time through smoke             |
| -------- | ------------------------------------------------- | ------------------------------ |
| 104      | Native rollout using revision 103's images        | 5m 52s from backup completion  |
| 105      | Candidate, including authenticated library access | 7m 39s from the previous smoke |

The deployed SHA is tagged [studio-server-2026-12-12-8175af8c8](https://github.com/valerypopoff/rivet2.0/tree/studio-server-2026-12-12-8175af8c8).
Both workers were ready at the two-worker floor. This run did not measure a
full seven-worker rollout or a failed upgrade followed by a production rollback.
Keep the 40-minute Helm and 180-minute job limits until those bounds are known.

### Preflight, read-only

From a checkout with `gh`, Git origin access, `gcloud`, the GKE auth plugin,
`kubectl`, Helm 3 and Node 24, set `GITHUB_REPOSITORY=valerypopoff/rivet2.0`
and run the following for the merged candidate.

```sh
yarn node deploy/studio-server/deploy.mjs --environment production --sha "$SHA" --preflight
yarn node deploy/studio-server/deploy.mjs --environment staging --sha "$SHA" --preflight
```

The local checks fetch both chart commits without truncating local Git history
and render the planned charts without applying resources. Only the disposable
Actions checkout uses a depth-limited fetch.
Keep files under `artifacts/ci-simplification/$SHA/<environment>/` private.

Compare the installed and candidate manifests, including service selectors,
secret references, migration hooks, resource requests and autoscaling limits.
The optional active-run gauge is described in [runtime autoscaling](runtime-autoscaling.md).

## Phase 5: Cutover complete

The two old HTTPRoutes have no Gateway parents. The temporary route Role,
binding and the corresponding admission exception were removed and the
staging install binding was verified. The old compute and data were left intact.

The deployment no longer checks bridge inventory or edits old routes.
A same-schema release upgrades once. On a compatible expansion, the installed
images get a wider read window before the candidate migrates. A rollback floor
above the installed schema still requires a maintenance release.

## Phase 6: Delete the frozen system

Count distinct SHAs deployed by `deploy-studio-server.yml` with passing
production smoke. Exclude staging, preflights and retries. Keep cleanup in
separate PRs.

1. **Complete after release 1.** [Revision 105](https://github.com/valerypopoff/rivet2.0/actions/runs/48912589568)
   passed production smoke for [`8175af8c8`](https://github.com/valerypopoff/rivet2.0/tree/studio-server-2026-12-12-8175af8c8).
   Removed the nine qualification workflows, the separate verification entry
   point, rehearsal and evidence producers, the manual API selector and
   obsolete classifier outputs. Every workflow now goes through actionlint.
2. **Chart cleanup after [release 2](#identity-migration-and-second-release).**
   The chart renders one execution StatefulSet in HA mode, Kubernetes autoscaling
   and native rolling updates. It no longer renders a controller, paired pools,
   request continuity resources or legacy release evidence. Compare rendered
   object identities and specs, then verify the real predecessor upgrade in
   disposable staging before production. Keep the API image bundle and its
   source until Docker manifest readers and supervisor tests can be separated
   safely. Preserve recording readers and local launchers.
3. Retire the archived qualification docs and references after their
   consumers are gone. The tagged revision preserves the original files.

## Acceptance

- The retired release buttons are absent on main. Each deployment has one SHA.
- A healthy staging run includes a fresh database, the real predecessor,
  migration, candidate and recorded published execution. Measure it on GKE.
- A normal same-schema production run takes one backup, upgrades once, and
  checks the authenticated application without publishing a fixture.
- Record distinct successful production SHA and run links before deletion.
  Preserve active runtime and local development dependencies throughout cleanup.
