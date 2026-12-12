# Move reusable staging into wartime-storyteller

Status: completed on December 2, 2026, at 14:08 UTC. New staging is verified; the old staging foundation is retired; production is unchanged.
Prepared on 2026-12-02 against develop `17516a2b8568f8d9535d32a150fd47af647d66b4`.
Reassessed on 2026-12-02 against the same source and fresh read-only cluster/IAM
metadata. The new protected staging target is selected. The dated results below supersede pending gates in the earlier investigation history.

## Implementation progress

The local implementation adds qualification-only dispatch, early production
exclusion checks, native admission policy generation, namespace-scoped actor and
janitor access, and journaled namespace-access creation. The local Kubernetes
canary passed 17 admission/RBAC checks, including PVC prebinding on update and
ACME solver NEG creation without named-NEG adoption. The original temporary-environment
project ban and normal release publication behavior remain intact.

The user approved **$50 incremental GCP spending and at most 24 hours of overlap**.
The replacement Autopilot cluster and dedicated VPC, subnets, NAT, static addresses
and private evidence bucket have been created. Its live cluster UID is distinct
from production. Configuration cutover and hosted qualification are complete. The private inventory is in
`artifacts/staging-migration-20261202/private/`; it is Git ignored and ACL restricted.
The live GKE canary passed 12 admission/RBAC checks and exact policy verification;
the new actor's UID-bound workload identity can obtain its intended read-only
Compute access. Repository style checks, the complete deployment-source verifier,
fresh Yarn/Cargo audits and eight debugger browser cases passed locally.

Autopilot corrections discovered during provisioning are part of the implementation:
explicit scope resources replace unsupported wildcard rules; the verifier accepts
only GKE-managed namespace exclusions; the coordinator gets only its two named
namespace roles. The approved ACME port can use an automatically named NEG, while
adopting a named NEG remains denied. Certificate-manager leader election must use
its own namespace, and a new Gateway starts with its ACME HTTP listener until the
first certificate is issued, then adds HTTPS before qualification.

The new staging identity must have both Compute read access and a working
Cloud Resource Manager `projects.get` call. `roles/compute.viewer` includes the
required project-read permission, but the API itself was disabled in the target
project. A real janitor startup exposed the resulting `SERVICE_DISABLED` 403;
enabling `cloudresourcemanager.googleapis.com` fixed it without broader IAM.
Verify this through the actual staging service account, not only the local
administrator's credentials, before accepting the initial janitor heartbeat.

The first hosted preparation on the empty cluster exposed a separate bootstrap
edge case: `kubectl get` with `--ignore-not-found` suppresses an empty collection
instead of emitting its JSON List. Inventory reads now omit that flag; only
named-object lookups use it. Missing named objects still return null, and denied,
malformed or paginated inventory remains a failure. The preparer regression
simulates the observed CLI behavior. The stopped attempt acquired no operation
lock and created no actor or qualification namespace. All 90 hosted-preparation
tests passed, and the corrected reader passed a read-only check against the
actual empty GKE registry and a missing named ConfigMap.

Both the immutable-input job and the actual staging job must use the protected
`rivet-managed-staging` environment. Otherwise the first job resolves only the
repository enable flag, forcing a repository-wide enablement even when staging
is explicitly approved. The input job retains only read permissions and no OIDC
write grant. Enable the staging environment for the approved operation and keep
the repository fallback disabled; restore the environment flag afterward.

The inventory found both retained staging applications idle and historical
operations closed. Their application workloads are stopped using normal
termination grace. Both PostgreSQL dumps were restored and verified locally;
the MinIO archives, recovery volumes, Secrets and workload/PVC metadata are
preserved in the restricted packet. The old cluster was retained as the rollback
copy until the successful hosted gates and final retirement recorded below.

The implementation and security prerequisites reached main through
[PR #306](https://github.com/valerypopoff/rivet2.0/pull/306) and
[PR #307](https://github.com/valerypopoff/rivet2.0/pull/307).
[PR #308](https://github.com/valerypopoff/rivet2.0/pull/308) fixes the confirmed
cost-statistics browser teardown deadlock; the replacement main image run
`46777556365` passed. [PR #309](https://github.com/valerypopoff/rivet2.0/pull/309)
fixes the fresh-registry preparation failure. [PR #310](https://github.com/valerypopoff/rivet2.0/pull/310)
keeps qualification admission scoped to the protected staging environment.
All listed PR checks passed. Exact-source tooling publication `46789193556`
stopped at a newly refreshed scan of npm's separately bundled tar. No operation
was admitted. [PR #311](https://github.com/valerypopoff/rivet2.0/pull/311) removes
that build-only package manager from the final actor and pins the compatible,
unaffected tar version in the API/executor's retained npm/pnpm copies. Real
archive-install and native-header checks and PR CI passed. The repair is merged;
fresh main image run `46795339716` passed application, tooling, security, storage,
browser and HA verification against the verified installed predecessor. The earlier push-triggered
run `46794320173` was cancelled before promotion because its default publication
head was ahead of running production. No production workload or publication
pointer changed during that cancellation. The successful replacement published
the validated security images; it did not deploy production.
Local develop preserves its six unpublished feature commits, which are excluded
from this security release.

The successful main image build also advanced the shared production manifest
reference as part of the separately approved security publication. It did not
deploy production. Staging-only rehearsals must preserve that new reference;
the original pre-security reference is not their expected baseline.

One implementation simplification preserves production access unchanged:
reuse `rivet-staging-coordinator@unstructured-448515.iam.gserviceaccount.com`.
It already has the required production identity/Helm observation bindings.
Grant it access only to the new staging cluster; do not replace those production
bindings merely to move the CI identity's home project. New node and workload
accounts still belong to `wartime-storyteller`. Shared release authentication
already requires retaining the source project.

### Hosted quota finding

Run `46800031154` passed immutable-input admission and cloud preparation, then
the actor could not be scheduled. GCP audit records identify the shared
`SSD_TOTAL_GB` quota in `europe-central2`: 912 GB used against a 1,000 GB limit.
The protected, long-lived actor needs a separate Autopilot node and another
100 GB boot disk. Its eviction protection must not be removed to fit existing
nodes. No operation registry or test namespace had been created at this point.

The same audit also contains rejected production node scale-up attempts. Six
production Pods remain ready and their templates are unchanged, but blocked
scaling headroom is a production concern; this is not a completed isolation
gate. New staging admissions were closed. The user subsequently authorized
calculating and requesting a justified increase. The [quota calculation](staging-quota-sizing.md)
found a 3,180 GB planning envelope, including the existing production scaling
ceiling, permitted staging handoff and a stated replacement allowance. A
3,200 GB request was accepted for review at 06:45 UTC on December 2 and its
approval was independently verified through Compute Engine at 06:47 UTC.
Allocated SSD capacity was then 912 GB, with all six production Pods ready and
zero restarts. Resource requests, scaling limits and the $50 migration cap are
unchanged. This removes the SSD blocker; it does not complete qualification or
prove every other resource constraint. Staging admission remains disabled.
Preserve the old staging rollback copy.

The attempt failed at the existing ten-minute actor-readiness deadline. Its
only Pod remained unscheduled, with no container startup, operation registry
or test namespace. After verifying the completed GitHub run and its durable
setup/actor identities, the operator deleted that exact Job with the existing
UID/resource-version-checked cleanup helper. Job and Pod absence were verified.
The source-owned setup closure then checked the unchanged healthy janitor,
saved the closure evidence and released only the matching cloud-lock generation.
The staging environment enable flag is false and its usual cost limit is
restored. This is cleanup of an unarmed startup failure, **not** a passed hosted
qualification or an independent interruption/recovery proof. Both remain open.

Future quota checks must include Autopilot boot disks, the actor's distinct
extended-duration node pool, node replacement overlap and production growth,
as well as application PVCs. A successful CPU-capacity check or enough space
for the first two staging nodes does not establish that combined headroom.

## Outcome and scope

The next hosted attempt, `46827826080`, started its actor successfully after
the quota repair, but failed before operation admission: the restricted actor
could not read `default/kubernetes` for its existing API-Service identity
check. The same missing grant would affect the janitor during cleanup. The
shared bootstrap now generates a read-only Role for only that named Service,
bound to both staging workers. Ten live GKE allow/deny checks passed, including
denied Service listing, API-Service mutation, Secret reads and Pod creation in
`default`. The focused package/isolation suite passed 77 tests with one expected
skip. No test workload or namespace was created by the failed attempt; it
does not count as the interruption/cleanup proof.

[PR #312](https://github.com/valerypopoff/rivet2.0/pull/312) delivered that exact
API-Service grant. Its main Build `46832332238` and tooling-only publication
`46832398586` passed. The existing source validator confirmed that the new
tooling uses unchanged application inputs from successful Build Images
`46795339716`; no additional application rebuild or production rollout was
needed. Independent-cleanup drill `46830163379` had one acknowledged stopped
prepare worker and kept its original `2026-12-02T09:11:19.117Z` expiry.
The failed run is now closed with operator-assisted cleanup: all 52 recorded
resources are independently absent and its exact cloud lock was released.
Further admissions remain closed. This is not a passed automatic recovery test.

At that unchanged expiry the independent janitor stopped the original actor,
then a second missing read permission blocked namespace verification: its
namespace-bound role could not read the two recorded access bindings. Packaging
now grants only named `get` access for those bindings, with positive and negative
canary checks. This is an authorization repair, not permission to bypass
namespace identity, accepted-work settlement or provider cleanup evidence.
After those reads were repaired, the same exercise exposed a dropped return
value in the janitor's wait helper: it observed the inventory but returned
`undefined` to settlement. The correction preserves the original polling,
shutdown and deadline behavior and adds an expired-namespace regression through
the actual helper. The original operation remains recorded as failed.
When GKE retired the already-drained actor node during provider garbage
collection, repeated takeover checks also lost the earlier process-exit proof.
That proof is now recorded only after the existing before/after Ready-node
checks and exact actor absence. Subsequent passes validate the recorded actor
and node identities and recheck actor absence, without requiring an empty node
to remain allocated. An unverified or changed writer still blocks cleanup.
Verification also respects the lifetime of namespace-scoped access: it never
recreates bindings in an acknowledged deleting namespace. Once the exact
namespace is absent, its recorded namespaced objects are necessarily absent;
cluster volumes and cloud resources still require separate absence checks.
This avoids depending on permissions which namespace deletion itself removes.

[PR #313](https://github.com/valerypopoff/rivet2.0/pull/313) delivered these
cleanup repairs; all 17 PR checks and main Build `46856738992` passed. The
tooling-only publication `46856766122` then stopped at a newly reported BusyBox
package vulnerability in its pinned base. The focused
[package-floor repair](../container-security.md#qualification-busybox-floor-december-2-2026)
preserves the existing image scans and reuses the verified application build.
The replacement tooling passed those two live gates as recorded below.

Both old application archives now have a second, checksum-verified private
cloud copy in the original evidence bucket. No expiry policy was added. Keep
that bucket, shared federation and coordinator identity when retiring the old
cluster and its exclusive network resources.

### Successful hosted gates on December 2

[PR #314](https://github.com/valerypopoff/rivet2.0/pull/314) delivered the BusyBox
floor and classified the independently built janitor Dockerfile as a tooling
input. All 17 PR checks, main Build `46861854358` and immutable tooling
publication `46861859133` passed. The existing verified application build
`46795339716` was reused; no production deployment was performed.

Automatic cleanup drill [46864847880](https://github.com/valerypopoff/rivet2.0/actions/runs/46864847880)
kept its original expiry and intentionally paused preparation after both data
claims bound. The workflow failed as expected. The independent janitor then
stopped the actor and removed the exact owned resources without operator-assisted
cleanup. Independent observation verified all 18 recorded resources absent,
waited for the original Job TTL, and verified release of the matching cloud
lock at 12:59 UTC. This is the passed automatic recovery proof; the earlier
operator-assisted attempt remains a failed automatic drill.

The ordinary post-recovery [Release Rivet run 46886868734](https://github.com/valerypopoff/rivet2.0/actions/runs/46886868734)
then passed the focused hosted qualification, recording/replay and owned-fixture
cleanup, using that exact tooling and application build. Its durable result is
`qualified`; retained cleanup reported healthy, data-cleaned and idle. Publication
and production deployment were skipped. Its elapsed time was 29 minutes
38 seconds including runner queueing. This one successful ordinary run also
satisfies the required subsequent staging cycle; no duplicate rehearsal is needed.

The rehearsal left a candidate newer than the deliberately unchanged production
predecessor. Its synthetic database, object data and recovery volume were
archived locally and to the restricted new evidence bucket before explicit
retirement of that exact retained installation. The next release will use the
existing fresh-bootstrap path; the ownership record is not relabelled to pretend
that the newer candidate is the production predecessor. All 11 recorded resources
and its ownership record were verified absent, and its exact lock was released
at 13:55 UTC. Normal termination and controller garbage collection were retained.

### Retirement and final state

The two old application namespaces and old Gateway were retired under their own
exclusive lock after archive checks, exact UID checks and verification that all
50 historical operations were closed. All 20 recorded application resources
were independently absent at 13:59 UTC. The old `unstructured-448515` staging
cluster, dedicated VPC, router/NAT, two static addresses, subnets and remaining
exclusive firewall rule were then removed through normal provider operations.
Final verification at 14:08 UTC also confirmed absence of its data and boot disks.
The original project, both private evidence buckets, shared coordinator/federation,
eight unrelated networks and unrelated private-service ranges were preserved.
The old retirement lock was released only after the completed receipt was saved.
This completed retirement within the approved 24-hour overlap window.

The protected staging configuration now targets `wartime-storyteller`'s separate
`rivet-staging` cluster and VPC. Its Gateway and independent janitor are healthy;
all three new-cluster operation records are closed. The retained application is
absent by design, so the next approved run uses normal fresh bootstrap. The
usual staging cost/time limits and disabled unattended-admission flag are
restored; the repository fallback remains disabled.

Read-only production verification at 14:07 UTC confirmed six ready Pods,
unchanged workload UIDs/templates and Helm revision 101. The already-approved
security publication pointer also remained unchanged throughout the migration
rehearsals and retirement. No production deployment, resource-request change or
scaling-policy change was performed.

Private receipts are `migration-final-verification.private.json`,
`retire-old-staging/result.private.json`, `production-unchanged.latest.json`
and `production-pointer.final-migration.json` under the ignored migration packet.
The local application archives and their checksum-verified cloud copies remain
available for explicit recovery; the retired cluster is no longer a live
rollback target.

Move the existing reusable GKE staging environment from `unstructured-448515`
into `wartime-storyteller`, keeping **a dedicated staging cluster and VPC**.
Production stays in `rivet-cluster`. This is a replacement of the staging
foundation followed by a controlled cutover, not a namespace move into the
production cluster.

Continue using the existing Release Rivet workflow, staging actor, independent
janitor, retained application and qualified production deployment path. Do not
introduce a second release system or change application/runtime behavior.

The production cluster, Helm values, database, object storage, resource requests,
scaling policy and public endpoints are outside the migration's write scope.

On December 2 the user explicitly approved an additional security prerequisite:
fix the failing main dependency audit, build new application images and permit
publication after validation, **without deploying to production**. This permits
the publication pointer to advance for the security release. Migration rehearsals
still use `qualification_only=true` and cannot publish or deploy. See
[the dependency compatibility notes](../container-security.md#javascript-dependency-refresh-december-2-2026). Any IAM change affecting a production identity needs its own
reviewed diff and verification before application. A successful staging run is
not permission to change any of these resources.

When security publication advances ahead of the intentionally unchanged running
production release, subsequent image builds must use the existing
`installed_predecessor_digest` input. Obtain that digest from the live Helm
installation and compare its images with the immutable predecessor manifest.
Keep publication freshness bound separately to the current registry head. Do
not deploy production, alter lineage checks or treat the publication pointer
as proof of what is installed just to make staging admission pass.

## Corrections from the first plan

- `deploy_production=false` still publishes and advances the production manifest
  pointer. Add an explicit qualification-only mode before the migration rehearsal.
- Verify production and staging identities before the first preparation write,
  including janitor updates, not only at later operation admission.
- Separate IAM and namespaces are insufficient to protect disks from Kubernetes
  controllers in the same project. Narrow the actor's unused PV permissions and
  prevent unapproved provider-resource references in staging manifests.
- Do not test access denial by attempting real production mutations. Use policy
  checks, supported server dry-runs and staging-owned canaries.
- Bootstrap staging through the existing fresh retained-application path. Do not
  make whole-database transfer or a new restore mechanism a migration prerequisite
  unless inventory establishes that application data actually needs transfer.
- A cancelled retained test can leave quarantine or a candidate ahead of
  production. Cleanup alone does not make that installation reusable.

## Verified starting point

Read-only Google Cloud project/cluster/IAM queries established the following on
2026-12-02. Installation details below additionally come from the latest local
restricted deployment configuration; those are configuration observations, not
a fresh inspection of every Kubernetes object.

| Item                              | Existing staging                                                         | Proposed staging                                                    | Existing production                      |
| --------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------- |
| Project                           | `unstructured-448515`                                                    | `wartime-storyteller`                                               | `wartime-storyteller`                    |
| Project number                    | `601520844163`                                                           | `530337102725`                                                      | `530337102725`                           |
| GKE cluster                       | `rivet-staging`                                                          | New `rivet-staging`                                                 | `rivet-cluster`                          |
| Region                            | `europe-central2`                                                        | `europe-central2`                                                   | `europe-central2`                        |
| GKE mode                          | Autopilot                                                                | Autopilot                                                           | Autopilot                                |
| VPC / subnet                      | `rivet-staging-vpc` / `rivet-staging-nodes`                              | Dedicated staging VPC/subnet with checked address ranges            | `default` / `default`                    |
| Control / actor / edge namespaces | `rivet-staging-control` / `rivet-staging-runners` / `rivet-staging-edge` | Dedicated staging namespaces; all object UIDs will be new           | Production application namespace `rivet` |
| Evidence bucket                   | `rivet-staging-evidence-601520844163`                                    | Separate staging bucket in target project; verify name availability | `rivet-production-evidence-530337102725` |
| Workload identity pool            | `unstructured-448515.svc.id.goog`                                        | `wartime-storyteller.svc.id.goog`                                   | `wartime-storyteller.svc.id.goog`        |

The target currently has `rivet-cluster`; no `rivet-staging` cluster was returned
by the repeated read-only inventory. Both clusters currently report control-plane
version `1.36.4-gke.2377000`; staging uses the `REGULAR` release channel and its
own node service account. Record their actual supported versions again at
provisioning rather than pinning this observation indefinitely.
The current staging hostname is
`rivet-staging.34.158.231.69.sslip.io`. Its embedded IP is part of the name: it
must not be treated as a hostname that automatically follows a replacement
Gateway. The configured retained application namespace is
`rivet-staging-main-7d030b114`; the name does not establish which version is now
installed. Re-observe the actual Helm release and manifest before migration.

Two shared validators deliberately reject `wartime-storyteller` today:

- [reusable-staging-state.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/reusable-staging-state.mjs), `reusableStagingSettings`.
- [runtime-qualification-execution.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/runtime-qualification-execution.mjs), `qualificationOperation`.

The operation validator also independently rejects the production cluster UID.
[temporary-staging-contract.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/temporary-staging-contract.mjs)
has a third project ban for destructive temporary infrastructure provisioning.
That mode is not needed for this migration and its ban must remain.

The [qualification publisher](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/.github/workflows/studio-server-runtime-qualification.yml)
pushes the qualified manifest and retags the shared `:production` reference even
when the outer Release Rivet workflow has `deploy_production=false`. That input
prevents rollout, not publication. The first plan did not preserve this distinction.

### Two identity dependencies that change the plan

1. The production `rivet-app` service account currently permits impersonation
   by the name-based Kubernetes identity `rivet/rivet-app` in
   `wartime-storyteller.svc.id.goog`. Another cluster in that project can produce
   the same identity if allowed to create that namespace and service account.
   Different clusters and ordinary naming conventions alone are insufficient.
   Google documents this [identity-sameness behavior](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/workload-identity#identity_sameness).
2. The production release deployer's IAM policy currently trusts the GitHub
   `rivet-production` environment through the `rivet-release` identity pool in
   project **601520844163**, the old staging project. Moving staging does not
   move this shared release identity infrastructure. **Do not delete the old
   project or its identity pool.** Migrating shared release authentication, if
   desired later, is a separate change with staging and production login tests.

## Non-negotiable boundaries

- Never run staging actors or the staging janitor in `rivet-cluster`. The janitor
  needs cluster-scoped namespace/Pod cleanup privileges; Kubernetes RBAC cannot
  restrict those privileges to name prefixes.
- Project co-location shares project administration, service agents, quotas and
  the workload identity pool. A separate VPC and cluster reduce exposure but do
  not recreate the old project boundary. Prove the narrower IAM and Kubernetes
  controls below before admitting staging work.
- "Production unaffected" is a measured acceptance requirement, not an absolute
  guarantee from separate clusters. Shared-project quota/IAM risks remain. Stop
  the migration if the required separation or resource headroom cannot be proved.
- Preserve exact cluster, namespace, Gateway, Pod, node and provider-resource
  identity checks, immutable image/tooling hashes, CAS ownership, lease expiry,
  independent cleanup, accepted-work draining and recording-storage guards.
- Do not shorten observation windows, increase timeouts to conceal failures,
  reset an expired operation, replay an uncertain write, or adopt an old
  operation under a new cluster identity.
- Keep credentials, kubeconfigs, database backups and raw recovery evidence in
  the restricted Git-ignored packet. Commit sanitized configuration examples,
  tests and documentation only.
- Paid infrastructure work needs an explicit migration budget covering both
  environments during overlap and the new idle foundation. Earlier benchmark
  allowances are not a migration budget.

## Phase 1 — Freeze the migration inputs, without stopping production

Owner: release operator. Output: reviewed private inventory and rollback packet.

1. Re-observe both clusters using explicit project, region and isolated
   kubeconfig paths. Record live kube-system UIDs, control-plane URLs, namespace
   UIDs, Gateway UID/address/listeners and the exact retained Helm release.
   Never rely on the user's default gcloud project or kubectl context.
2. Inventory staging database/schema, MinIO buckets/object versions, persistent
   volumes, recovery/encryption keys, server settings, scheduled work, retained
   test projects and any manually created data. Establish what must survive.
   Default to preserving data; synthetic fixtures may be recreated only after
   their ownership and disposability have been confirmed.
3. Inventory cluster/node versions, metrics, storage class, network policies,
   Workload Identity, node service account, registry access, DNS/TLS, actor
   operation volume, janitor state and all active/failed operation records.
4. Inventory relevant IAM on both projects, production service accounts,
   buckets, secrets and image registries, including inherited grants. Identify
   every production name-based workload principal and any staging identity with
   production mutation permissions. Do not rewrite unrelated IAM bindings.
5. Export protected `rivet-managed-staging` configuration, non-secret variable
   values and hashes to the private rollback packet. Record the production
   environment's configuration hash for a later unchanged check. Inventory
   repository-level fallbacks so a missing environment variable cannot silently
   choose production access.
6. Confirm target regional quota/headroom for a second Autopilot cluster, its
   Pods/nodes, addresses, Gateway/backend resources and disks. Record an overlap
   cost estimate and teardown checkpoint. Cover production's configured peak
   plus the staging actor, bootstrap, test replicas and cleanup overlap, not
   merely idle utilization. Bound staging demand with the existing operation
   concurrency and reviewed resource policy. Do not borrow production headroom,
   increase shared quotas automatically or change production scaling to fit.
7. Select the new staging hostname and certificate approach. Prefer a dedicated,
   stable staging name in an approved domain that passes the current DNS guard.
   If no suitable owned domain is available, explicitly use a new IP-derived
   `sslip.io` name and document the changed URL. Do not remove the existing
   production-domain exclusion to reuse a `litnet.com` name.
   Inventory staging OAuth callbacks, allowed origins, cookie/session settings,
   health checks and developer links that depend on the old URL. Test them with
   the new origin; do not weaken authentication to make the new URL work.
8. Record a production baseline: cluster/namespace identity, live image and Helm
   revision, storage identity, shared manifest pointer, current health and normal
   latency/error range. After tooling is delivered, arrange a cutover window
   without unrelated releases or promotion writers; settle existing work rather
   than cancelling it. Production requests continue throughout.

Read-only inventory examples, with stdout stored privately when it contains
installation detail:

```powershell
gcloud container clusters describe rivet-staging --project=unstructured-448515 --region=europe-central2 --format=json
gcloud container clusters describe rivet-cluster --project=wartime-storyteller --region=europe-central2 --format=json
gcloud projects get-iam-policy wartime-storyteller --format=json
```

Gate: exact source, protected production identities, data-preservation decision,
DNS decision and approved cost/time bounds recorded. A failed inventory read is
not evidence of absence.

## Phase 2 — Replace the project-only guard with an explicit target boundary

Owner: deployment code. Complete this before changing the hosted target.

1. Add behavior tests before changing either project ban. Preserve rejection of
   the production cluster and all existing malformed-input checks.
2. Reuse the existing `configuration.production` identity and read-only
   installation observation. Before the first cloud write, obtain and check its
   live kube-system UID, configured application namespace UID and API target.
   Derive a minimal non-secret production exclusion binding for the packaged
   staging settings from those checked facts. Include it in existing settings,
   driver and operation hashes; do not add a second operator-maintained copy of
   production identity or distribute production credentials to staging Pods.
3. Use one small shared identity validator, imported by configuration validation
   and operation admission, rather than duplicating a special-case allow flag.
   It must reject a missing/contradictory production identity, the same cluster
   UID or API target, stale/mixed source and destination IDs, and any attempt to
   treat the production application namespace as a staging target. Compare the
   full cluster resource identity, not the short cluster name alone: old and new
   staging deliberately have the same short name in different projects.
4. In `prepare-hosted-release.mjs`, perform the production exclusion and staging
   UID checks before acquiring the evidence lock or creating/updating janitor
   code or workloads. Currently the full predecessor inspection follows that
   preparation. Keep its complete checks, but move/reuse the minimum identity
   reads needed for early safety. Repeat target UID/Gateway checks at existing
   operation and command boundaries. A protected field alone is not live proof.
5. Preserve existing behavior for staging in a separate project. Require the
   extra production binding for this shared-project case. Do not hard-code a
   current production UID into source or add an `ALLOW_PRODUCTION` switch.
6. Audit cleanup/discovery assumptions that previously relied on a different
   project. Keep exact operation nonce/UID ownership and exact NEG-to-backend
   relationships. Production disks, NEGs, backends and health checks in the same
   project must remain unrelated inventory. Incomplete/paginated cloud results
   must still fail closed; handle pagination only if required by the observed
   target inventory, with complete traversal tests, never by ignoring it.
7. Leave temporary environment provisioning and its project exclusion unchanged.
   Do not make its cluster/network deletion machinery eligible for this project.

### Qualification-only workflow mode

Add one explicit `qualification_only` boolean to
[Release Rivet](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/.github/workflows/studio-server-qualify-release.yml), default
false so ordinary releases retain their behavior. It must require
`deploy_production=false`, new qualification rather than production-only reuse,
and no sizing/recovery/production-preflight inputs. Reject contradictory inputs
before credentials or paid preparation.

This mode runs the normal build-input checks, full selected staging suite and
cleanup, and retains the usual sanitized result artifact. It skips both the
publisher and deployment jobs. It does not push a release manifest, retag
`:production`, acquire production write credentials or emit a deployable
publication result. Keep the existing publisher unchanged for normal releases;
do not infer qualification-only behavior from a missing/failed result.

Update [check-ci-workflows.mjs](../../../scripts/checks/check-ci-workflows.mjs),
[release-workflow-policy.test.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/release-workflow-policy.test.mjs)
and the owning input/operation tests. Cover every mode combination and assert
that qualification failure/cancellation cannot reach publication or deployment.

Primary owners:

- [prepare-hosted-release.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/prepare-hosted-release.mjs).
- [reusable-staging-state.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/reusable-staging-state.mjs) and [runtime-qualification-execution.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/runtime-qualification-execution.mjs).
- [reusable-staging-prerequisites.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/reusable-staging-prerequisites.mjs), [reusable-staging-cloud.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/reusable-staging-cloud.mjs) and [reusable-staging-cleanup.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/reusable-staging-cleanup.mjs).
- [package-reusable-staging.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/package-reusable-staging.mjs), [reusable-staging-coordinator.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/reusable-staging-coordinator.mjs) and [staging-coordinator-access.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/staging-coordinator-access.mjs).

Gate: local positive/negative tests pass; no runtime or production deployment
guard has been relaxed. Commit and deliver this tooling through normal CI before
using it in the new hosted environment.

## Phase 3 — Build the new foundation with staging-only authority

Owner: infrastructure administrator. Use an explicit, reviewable provisioning
recipe plus the existing staging packager; do not reuse the temporary destroy
path. Apply administrative IAM/RBAC separately from the routine release actor.

### Cluster, networking and persistence

1. Create `rivet-staging` in `wartime-storyteller/europe-central2`, with a dedicated
   VPC, subnet and non-overlapping Pod/Service ranges. Match the supported GKE
   mode/channel and required multi-zone behavior of current qualification.
2. Use a dedicated minimally privileged node service account. Do not inherit a
   broadly privileged default or production node account. Grant only the image
   read, logging and monitoring access actually required.
3. Provision dedicated staging Gateway/address/certificate, namespaces, operation
   storage and Delete-reclaim CSI storage. Verify metrics and controller health.
   Match existing cluster functionality before introducing optional changes.
   After the security boundary below is installed, use the existing packager to
   install the initial reviewed janitor and its RBAC administratively. Wait for
   its exact code digest and live health before hosted preparation; that path
   expects an existing healthy janitor and cannot bootstrap an absent one.
4. Keep the retained PostgreSQL/MinIO topology used by staging. Give it new
   staging-only credentials and volumes; do not point it at production Cloud SQL,
   buckets, recovery keys or service accounts.
5. Preserve default-deny rules and the explicit ingress/egress needed for DNS,
   registry pulls, Google APIs, the metadata server, PostgreSQL, MinIO and
   qualification observers. Do not peer the staging VPC with production simply
   for convenience. Verify any public production addresses are outside mutation
   targets even where normal public connectivity exists.
6. Record the newly observed UIDs, address and server in the private configuration.
   Recalculate trusted client/forwarding CIDRs for the new Gateway; never copy
   old proxy IP trust or open `/0` as a migration workaround.

### IAM and identity-sameness prevention

1. Create distinct target-project GSAs for cloud inventory and nodes as required
   by existing duties. Reuse the existing CI coordinator's proven read-only
   production access, granting it only the additional new staging access.
   Keep janitor Compute access
   read-only. Routine staging identities must not receive project-wide
   `container.admin`, IAM policy mutation, service-account-key creation or
   production service-account impersonation.
2. Reuse the existing trusted GitHub OIDC provider and coordinator's exact
   repository/`rivet-managed-staging` environment subject. Keep the `rivet-production`
   subject and deployer unchanged. The provider project number and resource
   project number are different concepts: do not globally replace 601520844163.
3. Grant bucket/secret/registry access on the exact staging resources. Preserve
   the production observer's required read-only access; separate that from
   staging mutation rights. Review effective permissions, not just role names.
   Include the qualification publisher's access to the new evidence bucket and
   keep old evidence readable for its existing authorized consumers.
4. Install an administrator-owned admission boundary before giving the actor
   namespace/workload creation rights. It must limit staging actors to approved
   staging/control/operation namespaces, prevent creation/use of the production
   `rivet/rivet-app` identity or any other inventoried production identity, and
   reject production GSA annotations. Check Pod templates as well as direct Pods
   and ServiceAccounts; changing controllers must not bypass it.
5. Use supported native admission controls for the selected GKE version. Staging
   identities must not edit/delete the policy or its binding, grant themselves
   broader roles, impersonate protected principals, or bypass it through token
   requests. Keep cluster/system controller requirements working. If these
   boundaries cannot be established and tested, stop before running staging
   actors in this project.
   Use explicit `failurePolicy: Fail` and enforcing `validationActions: [Deny]`,
   not warning/audit-only policies. Match protected namespace names and resource
   shapes, not a removable label or only the actor's request identity: controller
   requests use different identities. Prefer a self-contained policy without
   parameter objects. If parameters are required, protect their deletion and
   replacement as well as updates, and deny when missing. Verify the policy and
   binding identities/content before each hosted operation. See the
   [native admission policy contract](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/).
6. For new staging workload grants, prefer immutable KSA UID principals where
   supported by the target API. Google documents [UID and cluster principal
   selectors](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/workload-identity#reference_kubernetes_resources_in_iam_policies).
   Do not grant a whole cluster and a service account as two IAM members expecting
   an AND condition; members grant alternatives. UID-bound grants require an
   explicit update after ServiceAccount replacement.
7. Do not silently change production authentication as part of provisioning. If
   a production grant cannot be protected from staging's effective capabilities,
   resolve that specific grant with a separately reviewed, tested IAM change
   before continuing. Avoid adding an external identity service or preview
   federation feature to this migration.

### Prevent controller-mediated access to production resources

The current `stagingActorRole` grants PersistentVolume CRUD. The inspected
qualification path creates PVCs and reads controller-created PVs; it does not
need to import existing disks. Same-project disks can be imported with a PV
`volumeHandle`, whereas cross-project attachment is unsupported by GKE. This is
a material change in exposure, documented in [GKE persistent volumes](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/persistent-volumes).

- Split PVs out of the actor's generic CRUD rule and allow only the reads needed
  for inventory. Preserve controller-owned dynamic provisioning and cleanup.
- For staging-authored storage, allow the approved dynamic StorageClass and new
  claims. Reject static disk/snapshot imports, prebinding to unrelated volumes,
  and direct Pod provider-volume references. Verify ordinary controller binding,
  resize and deletion still work. A read-only actor GSA alone does not restrict
  what a more privileged CSI controller can do on its behalf.
- Review rendered Gateway/Service/Ingress resources for existing IP, certificate,
  NEG and backend references. Permit only the frozen staging foundation and
  fresh operation-owned resources. Remove unused actor Gateway mutation rights
  if the complete exercised path only needs the existing read plus HTTPRoute
  writes; otherwise constrain the required writes explicitly.
- Add real staging-canary checks for these indirect paths as well as IAM checks.
  Never try attaching a real production disk or changing a production address
  to demonstrate that it fails.

Required denial checks use policy analysis, Kubernetes authorization checks and
supported **server-side dry-runs**, plus equivalent staging-owned canaries for
actual execution. Do not send DELETE/PATCH/write requests to production or read
production secret contents as a permissions test. Check that staging principals
cannot mutate production namespaces, impersonate production GSAs, elevate IAM,
edit admission policy or import unapproved provider resources. Positive probes
establish that ordinary actor/janitor operations still work. Redact tokens and
secrets from receipts.

Gate: the new foundation is healthy and the specified production mutation paths
are blocked by tested IAM, RBAC and admission controls. Record allowed observation
rights explicitly; an exception permitting production mutation blocks activation.
A successful staging deployment alone does not establish this boundary.

## Phase 4 — Bootstrap fresh staging and preserve required data

Owner: release operator, using the current documented backup/restore owners.

1. Classify the old data first: qualification-owned fixtures, manually maintained
   application data, and control/operation evidence. Archive the old state before
   retirement. Do not automatically clone the database, copy all server settings
   or build a new generic restore mechanism for a disposable test environment.
2. Stop new old-target qualification dispatches, allow admitted work to finish,
   and resolve any uncertain/failed operation through its existing recovery path.
   Keep the old janitor running. Freeze manual staging writes and scheduled
   producers for the final data capture; production remains live.
3. Use the existing fresh retained-application bootstrap with the independently
   observed production predecessor. Let it create new namespace/storage and
   ownership records, then create its ordinary owned test fixture. Do not carry
   old fixtures, Kubernetes storage handles, locks or registry objects across.
4. If inventory identifies non-disposable application data, select the existing
   supported export/import or backup/restore path for that data before cutover.
   A full restore requires a consistent PostgreSQL backup, matching MinIO object
   versions, keys and a rehearsed restore into fresh owned storage. Verify shared
   snapshots and recording replay. Do not weaken retained-owner checks or invent
   cleanup receipts to adopt restored resources. Keep copied schedules and other
   external-effect producers inactive; review/rebind hostnames and credentials.
   If safe transfer is unproven, keep the old environment and stop retirement.
5. Verify the **fresh** control registry, janitor health state, runner operation
   volume and retained-application ownership record are bound to new object UIDs.
   Reconcile restored application data through the retained-application owner;
   do not restore old locks, live Pod references, cleanup intents or claim tokens.
6. Preserve old operation/evidence history as history. Never edit a completed
   certificate, rewrite its project ID, or use it as qualification of the new
   cluster. If an old operation remains unsettled, resolve it on the old target
   before permitting a new target operation.

Gate: every data class has an explicit preserved/transferred/recreated disposition
and no active old-target writer remains. Fresh bootstrap is the existing supported
path; any required transfer must pass its own preservation checks first.
Rollback remains possible without changing production.

## Phase 5 — Switch protected staging configuration and qualify

Owner: release operator. This is a reversible candidate cutover until it passes.

1. Render/package the new driver and janitor with the exact approved main tooling
   source and image digests. Verify package hashes, Kubernetes access,
   independent janitor health, DNS/TLS, metrics and storage prerequisites.
   Start the cutover only after normal tooling CI is complete. Observe production
   health and remaining project quota throughout provisioning and qualification;
   fix the stop thresholds beforehand using existing production alerts/SLOs and
   the Phase 1 headroom budget. Stop new staging work and settle it normally if
   those thresholds are reached. Never change production resources to rescue the
   staging experiment.
2. Update **only** the `rivet-managed-staging` environment's relevant values:

   | Setting                                   | Action                                                                                                                                                                                                                                                                                                                                                                                                                                          |
   | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `RIVET_DEPLOYMENT_CONFIGURATION`          | Update as one reviewed JSON: `staging` has new cluster/context/server, Gateway and namespace/retained identities and verified address trust; top-level `evidenceBucket` selects the new bucket; top-level `janitorServiceAccount` selects the new target-project janitor GSA. Preserve the `production` observation section. Derive the non-secret exclusion binding during preparation rather than maintaining another manual production copy. |
   | `RIVET_GOOGLE_SERVICE_ACCOUNT`            | Retain the existing coordinator; its production read-only bindings remain unchanged.                                                                                                                                                                                                                                                                                                                                                            |
   | `RIVET_GOOGLE_WORKLOAD_IDENTITY_PROVIDER` | Retain the shared provider if reused; change only if a separately tested provider was explicitly provisioned.                                                                                                                                                                                                                                                                                                                                   |
   | Qualification limits and suite            | Preserve existing enabled flag, reviewed cost/time bounds, focused/full selection, execution/continuity profiles and capacity rules.                                                                                                                                                                                                                                                                                                            |

   Do not change `rivet-production` secrets/variables or repository defaults as a
   shortcut. Preserve its current configuration hash and production OIDC subject.
   The packager checks that `janitorServiceAccount` belongs to `staging.projectId`;
   changing the cluster alone while leaving the old janitor account cannot work.

3. Start the ordinary [Release Rivet workflow](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/.github/workflows/studio-server-qualify-release.yml)
   with explicit **`qualification_only=true` and `deploy_production=false`**,
   an existing successful main `build_run_id` and compatible tooling. The new
   mode must have passed Phase 2; the current deployment flag alone is insufficient.
4. Keep image scans, provenance/run-attempt checks, predecessor observation,
   upgrade, recordings/replay, browser/web-app/endpoint checks and owned-fixture
   cleanup required by the selected ordinary suite. Do not substitute the sizing
   mode or a local smoke for normal qualification.
5. Complete one controlled cancellation/recovery exercise against disposable
   staging-owned fixtures. Prove independent cleanup survives a lost actor or
   coordinator, respects original deadlines and never selects production or
   shared staging foundation resources. Preserve failures as failures.
6. Verify the private operation receipt and sanitized qualification artifact bind the new
   project, cluster and actual run/attempt. Check old operations cannot be resumed
   in the new environment. Recheck production cluster identity, image digests,
   Helm revision, storage identity, shared manifest pointer and ordinary health
   without production writes. Skipped publication/deployment are expected; the
   staging and cleanup jobs must actually succeed.
7. Before resuming normal dispatches, prove the retained application is reusable
   against the **then-current production predecessor**. A qualification-only
   rehearsal may leave a newer candidate, and a cancelled run may quarantine it.
   Use explicit recovery/reseed and fresh ownership checks as required; do not
   mark it idle or relabel its manifest by hand. For this migration, a completed
   rehearsal can leave a candidate newer than deliberately unchanged production.
   If its owned fixtures are removed and the entire staging application is
   verified empty, an operator may retire that exact application namespace and
   ownership record under the shared staging lock. Verify normal namespace,
   CSI and NEG deletion before releasing the lock. Preserve the original
   completed operation receipts. The next attempt then uses the existing fresh
   bootstrap path; this is explicit decommissioning, not adoption of a different
   predecessor. A nonempty application needs preservation/recovery instead.
   Prefer a
   compatible rehearsal build with current production application bits if the
   normal tooling/application proof permits it, but never bypass that proof.
8. Mark the new staging environment active only after qualification, cleanup and
   retained readiness pass. Resume normal dispatches there. The next production rollout, if
   requested, must use its ordinary protected preflight and recording-storage
   transition guard; this migration is not a production rollout authorization.

Gate: a real hosted staging-only run passes, its cleanup is verified, isolation
checks pass, and the next operation can use a verified matching retained
installation or a verified empty fresh-bootstrap target. The production
baseline is unchanged. Any publication-pointer change must belong to the separately
approved, successfully qualified security release; migration-only rehearsals
must leave that pointer untouched. A local pass or green image
build is insufficient.

## Rollback and retirement

Retirement is now complete. The live-cluster rollback procedure below applied
during cutover, before retirement. Recovery requiring the former installation
must use its preserved archives and an explicitly provisioned target; changing
the protected configuration back to the deleted cluster cannot restore it.

If candidate cutover fails, close new admissions, settle the exact operation via
its current janitor/recovery path, and preserve its packet. Restore the previous
protected staging configuration and old GSA reference only after confirming no
operation can continue against a mixed target. Revalidate old UIDs and janitor
health before resuming. A lost acknowledgement requires reconciliation, not
repeating the write or deleting a lock.

The old staging data can serve as the rollback copy because it was frozen. Do
not merge databases or carry new claim/lease records back into it. If developers
were allowed to create new data after cutover, explicitly preserve/reconcile it
before returning to the old data copy.

Run the automatic interruption/cleanup drill before the normal hosted
qualification. One successful ordinary qualification after that recovery is
also the subsequent staging cycle; do not repeat an identical rehearsal just
to count it twice. If the ordinary qualification ran before the recovery drill,
a subsequent ordinary cycle is still required. Preserve all observation
windows, cleanup proofs and normal qualification checks.

After that successful post-recovery qualification, review removal of the old
staging foundation within the approved overlap budget. Inventory exact cluster, VPC/subnet, IP,
Gateway, disks, buckets, service accounts and bindings before each destructive
step. Check sharing first; delete only old **staging-owned** resources. Preserve
required evidence/backups under the documented retention policy.

In particular, retain the old project's `rivet-release` Workload Identity pool,
providers and any other resources still used by production or shared CI. Keep
the project itself. Removing it is not part of staging retirement.

Do not require a production deployment just to reach retirement. The
qualification-only run after recovery supplies the ordinary cycle and its
retained-readiness check. Reuse completed checks on unchanged code and the
verified application build when only qualification tooling has changed;
new tooling still requires its own scans and exact-source binding.
Before restoring the old staging
configuration, also verify its retained predecessor is still compatible with
current production. Rollback is not a promise that an arbitrarily stale retained
application can immediately run another qualification.

## Validation matrix

Add coverage to existing owners rather than duplicating the release harness.

| Boundary                                                               | Required result                                                                                                                 |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Separate-project current configuration                                 | Continues to validate and run.                                                                                                  |
| Shared project, dedicated approved staging cluster                     | Passes only with complete verified production exclusion binding.                                                                |
| Production cluster with renamed context or spoofed staging name        | Rejected before evidence-lock, code or janitor mutations.                                                                       |
| Missing/mixed/stale cluster UID, server, Gateway or namespace identity | Rejected; no fallback to ambient context.                                                                                       |
| Temporary infrastructure mode in target project                        | Still rejected.                                                                                                                 |
| Same-project production disk/NEG/backend/health check                  | Never adopted as staging cleanup inventory.                                                                                     |
| Static disk/snapshot import or direct provider volume                  | Denied in the staging canary; dynamic claims still bind and clean up.                                                           |
| Partial or replaced cloud inventory                                    | Fails closed; no inferred cleanup success.                                                                                      |
| Old operation and new cluster                                          | Cannot resume, mutate or claim the old operation.                                                                               |
| Empty registry on new cluster                                          | No automatic adoption of old retained ownership records.                                                                        |
| Effective staging IAM/admission permissions                            | Positive staging operations work; read-only authorization checks and staging canaries deny production mutation/elevation paths. |
| Removed policy label, controller-created Pod or changed policy binding | Cannot bypass the enforcing admission boundary.                                                                                 |
| Restored data                                                          | Database, object versions and keys agree; representative recordings replay.                                                     |
| Qualification-only run                                                 | Uses the normal suite; publication/deployment skipped and shared pointer unchanged.                                             |
| Contradictory mode or production-reuse input                           | Rejected before credentials/paid preparation.                                                                                   |
| Ordinary release mode                                                  | Publication and deployment behavior remains unchanged.                                                                          |
| Cancellation/expiry                                                    | Accepted work settles and only exact owned resources are removed.                                                               |
| Retained state after cancellation or newer candidate rehearsal         | Explicit recovery/reseed required before incompatible reuse.                                                                    |
| Rollback                                                               | Old configuration and identity work after settlement; no concurrent mixed targets.                                              |

Focused test commands for the implementation phase:

```powershell
yarn node --test deploy/studio-server/scripts/reusable-staging.test.mjs deploy/studio-server/scripts/runtime-qualification-execution.test.mjs deploy/studio-server/scripts/prepare-hosted-release.test.mjs
yarn node --test deploy/studio-server/scripts/reusable-staging-transport.test.mjs deploy/studio-server/scripts/reusable-staging-coordinator.test.mjs deploy/studio-server/scripts/retained-staging-application.test.mjs
yarn node --test deploy/studio-server/scripts/temporary-staging.test.mjs deploy/studio-server/scripts/deployment-adapter-preflight.test.mjs deploy/studio-server/scripts/qualified-deployment-inputs.test.mjs
yarn node --test scripts/ci/release-workflow-policy.test.mjs deploy/studio-server/scripts/runtime-qualification-publication.test.mjs deploy/studio-server/scripts/release-qualification-policy.test.mjs
yarn node scripts/checks/check-ci-workflows.mjs
yarn node scripts/checks/check-doc-links.mjs
git diff --check
```

Run the new shared identity validator/admission-policy tests as well. Use normal
repository source/security/workflow checks for the final code diff and the
Git-ignored pre-push recurrence checklist before committing or pushing. Do not
repeat unrelated performance experiments: this change has no endpoint execution
hot-path edits. Measure staging qualification wall time including queueing and
target-project quota pressure; investigate any production contention rather than
claiming that separate clusters eliminate shared-project effects.

## Completion and documentation

- [x] Inspect current repository owners and live project/cluster/IAM metadata.
- [x] Record the plan and distinguish configured state from unverified live state.
- [x] Reassess preparation order, manifest publication, controller permissions and retained recovery assumptions.
- [x] Complete private resource/data/identity inventory and approve the migration budget.
- [x] Deliver early target validation, qualification-only mode and permission regressions through normal CI.
- [x] Provision and verify the isolated new foundation and permissions.
- [x] Preserve/verify staging data and establish fresh coordination identities.
- [x] Pass hosted qualification-only, cancellation/recovery and production/pointer unchanged checks.
- [x] Exercise rollback readiness and complete an ordinary staging cycle after recovery.
- [x] Retire only old staging-owned resources; retain shared release authentication.

Update [automated-runtime-qualification.md](automated-runtime-qualification.md)
with actual installed project/cluster identities, same-project IAM/admission
requirements, revised configuration shape and dated hosted receipts. Update
[deployment-operations.md](deployment-operations.md) and
[external-storage-deployment.md](../external-storage-deployment.md) only where
operating instructions change. Keep
[temporary-staging.md](temporary-staging.md)'s production-project exclusion
explicit. Replace this plan's pending items with evidence as each gate completes;
do not describe proposed resources or unrun checks as deployed or passed.
