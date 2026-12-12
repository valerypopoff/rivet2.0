# Staging disk quota admission

**Status on December 3, 2026.** Repository implementation and local validation are complete. The next separately approved release must qualify its private operator while admission is closed and compare the estimate with the disks used by normal staging qualification. Previous release packets, running production, disk sizes and resource reservations remain unchanged.

## What admission counts

[Regional headroom](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/staging-regional-headroom.mjs) previously assumed a 64 GiB recovery disk. The operator and hosted coordinator now use the [same calculation](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/staging-disk-claims.mjs). PostgreSQL and MinIO each request `2Gi` through the same builder that [creates the claims](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/qualification/provider-gate.mjs). Recovery uses the enabled, installed production Helm request. The staging storage class must provision a zonal GKE balanced or SSD Persistent Disk. Each disk rounds up separately. Unsupported classes and quantities beyond the [provider's per-disk maximum](https://docs.cloud.google.com/compute/docs/disks/persistent-disks#maximum_capacity) stop admission.

| Recovery request | Verified reusable disks | Gross data GiB | Credited GiB | Initial additional GiB with a 100 GiB actor boot disk |
| --- | --- | ---: | ---: | ---: |
| 64 GiB | None | 68 | 0 | 168 |
| 64 GiB | All three | 68 | 68 | 100 |
| 64 GiB | Both stores | 68 | 4 | 164 |
| 96 GiB | None | 100 | 0 | 200 |
| 96 GiB | Both stores | 100 | 4 | 196 |
| 96 GiB | Both stores and an expandable 64 GiB recovery disk | 100 | 68 | 132 |
| 32 GiB | None | 36 | 0 | 136 |

Both the initial allowance and the planning upper bound use the same additional data GiB. Boot disks, CPU quotas, approved floors, GKE scheduling and the existing rollout deadlines retain their previous behavior.

## Ownership and failure behavior

1. [Hosted preparation](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/prepare-hosted-release.mjs) verifies both cluster identities and staging isolation, then reads the production Helm values and staging storage class before taking the setup lock. The two cluster reads, disk observations and final regional quota read share a 60-second deadline. Each command gets at most 15 seconds and the time remaining. A late result produces a timeout before a quota receipt or setup lock can be created. A disk inspection failure is reported separately from a regional quota failure. Only recovery enablement and size leave the Helm reader. The [independent installation inspection](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/runtime-qualification-installation.mjs) must agree with the exact admitted request before actor launch.
2. The [operator](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/qualification-capacity-adapter.mjs) reads disk inputs on the first and final samples. Intermediate polls reuse that attempt's disk observation and still read fresh regional quota and check approval expiry. A changed claim, allocation credit or class at final preflight stops the attempt. The existing cancellable 15-second sample limit still applies. The hosted coordinator independently measures again for direct and operator dispatches.
3. Omit `ownedClaims` to budget all the disks. An existing review with `ownedClaimsGiB: 0` remains valid. To request credit, the protected 30-minute placement review must include `stagingNamespaceUid` and one entry per claimed disk in `ownedClaims`, each with `name`, `pvcUid`, `pvUid` and the GCE `diskId` as a string. A positive aggregate is rejected. The [reader](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/staging-disk-observation.mjs) checks the idle ownership record, namespace, binding, disk identity, class and allocation. It only reads named reviewed disks. A healthy omitted disk gets zero credit. Duplicate, changed or unverifiable evidence stops admission.
4. Before any PVC creation, the [provider](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/qualification/provider-entry.mjs) checks the complete rendered chart for an unexpected disk or claim template. It requires individual resources and rejects generic and typed lists, including `PersistentVolumeClaimList`, as well as manifests with a top-level `items` array. This prevents Helm from expanding claims that admission never counted. Ordinary bootstrap uses the verified predecessor chart and the candidate. Sizing bootstrap uses the candidate. Adoption checks all three bound claims. For each credited claim, it rechecks the PVC and PV identities and reads the named GCE disk again. The disk must still be `READY`, match the reviewed ID and cover the admitted credit. Uncredited claims require no Compute reads. A missing store, a shrink, or an unsupported resize requires reconciliation. Admission itself never creates, resizes or deletes a disk.

## Local verification

The [disk tests](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/staging-disk-claims.test.mjs) check per-claim arithmetic, compatible reuse and the manifest quantities Kubernetes will receive. Historical bare `010` requests eight bytes. Quoted `"010"` requests ten. The test keeps both spellings independent of how the current chart renders them.

The [real CLI tests](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/runtime-qualification-execution.test.mjs) cover a missing disk receipt after inspection, a lock already held when execution tries to start, and a failed provider operation. A failed execution step can request [staging setup lock recovery](automated-runtime-qualification.md#staging-setup-lock-recovery) only when its input checks confirm it never started work. The setup tests independently check local execution evidence, cloud lock ownership, actor absence and janitor health before release.

The [hosted setup test](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/prepare-hosted-release.test.mjs) takes the lock at exact initial capacity using one verified store disk, even when the planning estimate exceeds available quota. A one-GiB deficit, a denied read or an expired observation stops setup before the lock. A fake clock covers expiry before and after the final quota command. The [operator tests](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/qualification-capacity-adapter.test.mjs) exercise cached polls, the final fresh observation and a new attempt. The [provider preparation tests](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/reusable-staging.test.mjs) cover retained adoption, fresh installations with and without a disk receipt, and sizing. The [Helm test](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/backend-overlap-helm.test.mjs) checks the actual chart and the authorized surge with the pinned tools.

```sh
yarn node scripts/ci/verify-rollout-source.mjs
yarn node scripts/ci/verify-rollout-source.mjs --native-provider
yarn node scripts/checks/check-doc-links.mjs
```

The native provider suite includes the Helm render and requires the qualification image's pinned Node, kubectl and Helm. The later Kubernetes CI suite omits tests already run in that lane. Standalone Kubernetes verification still includes the Helm test. These checks run without staging or production credentials.

On December 3 the local rollout source checks passed 1,006 tests and the native provider checks passed 193, with nine conditional skips in total. The disk tests also caught deliberate regressions when a store received more credit than it requested and when the operator reused a cached disk observation at final preflight. Live permissions and actual disk use still need verification on the next approved release.

## Next approved release

1. Prepare the successor operator against the selected tooling checkout. Apply the [reader update](../operator-updates/staging-disk-reader.patch) **only to the successor's private source directory**. From the checkout root use `git apply --check --directory=<successor-relative-directory> <patch-path>` before applying it. This update was tested on a source-only copy of the current reader. It adds the bounded disk read and compares the per-claim report as well as the quota counters. Never modify a frozen packet, reuse its qualification receipt, or copy credentials into Git.
2. Run the existing [closed-admission review](staging-capacity-wait-plan.md) on the approved successor. Verify that its reader and hosted identity have the required read access. With positive credit, check the named PV and disk reads under the applicable identities. If access is missing or the observation exceeds the existing deadline, stop. Do not widen IAM, extend the wait, or default to the old allowance. The standalone hosted quota-access probe remains available and does not qualify the disk reader.
3. During the next ordinary warm staging run, compare the private per-claim receipt with the claims actually created or reused. Reconcile any mismatch before promotion. This requires no separate rollout, benchmark, quota increase or live disk shrink.
