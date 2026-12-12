# Shared staging quota calculation — December 2, 2026

The table below records the December 2 quota request. Its 68 GB of staging data disks reflected the sizes used that day. For a new staging release, follow [staging disk quota admission](staging-disk-admission-plan.md) to calculate the current requests and verify any retained disks.

The requested `SSD_TOTAL_GB` limit for `wartime-storyteller` in
`europe-central2` is **3,200 GB**. Google accepted the request for review at
06:45 UTC. At 06:47 UTC, both the quota preference and Compute Engine reported
the approved **3,200 GB** limit, with 912 GB allocated. Production still had
six ready Pods and zero restarts. Staging admission remains disabled pending
the remaining migration checks; quota approval is not a qualification pass.

This supersedes the initial, uncalculated 2,000 GB proposal. It is a planning
allowance, not measured occupancy, a new resource reservation, or a spending
authorization. The migration remains capped at $50 and 24 hours of overlap.
No production deployment or production scaling-policy change is authorized.

## Evidence and calculation

Read-only observations found six production nodes, two active execution Pods,
and a live execution maximum of seven. Every configured node pool uses 100 GB
balanced boot disks. Existing balanced persistent disks total 112 GB; the
separate 64 GB standard disk does not consume this SSD quota. Node allocation
changes asynchronously: shared SSD usage was 812 GB and later 912 GB during
this investigation. Neither observation establishes peak demand.

The exact hosted operation and locally rendered chart preserve a maximum of
seven active plus seven retiring execution Pods. Required hostname
anti-affinity applies across both pools. The focused rehearsal normally starts
with three old plus three new Pods, but its existing autoscaling and handoff
guards allow higher counts; do not size the quota only for that initial count.

| Allowance                                                                    | Initial six-worker handoff | Full permitted handoff |
| ---------------------------------------------------------------------------- | -------------------------: | ---------------------: |
| Six existing production boot disks and persistent disks                      |                     712 GB |                 712 GB |
| Five additional production hosts for growth from two to seven execution Pods |                     500 GB |                 500 GB |
| Staging execution hosts, one per Pod                                         |                     600 GB |               1,400 GB |
| One staging foundation host and one protected actor host                     |                     200 GB |                 200 GB |
| Staging PostgreSQL/MinIO claims plus legacy recovery claim                   |                      68 GB |                  68 GB |
| Three additional node-replacement boot disks                                 |                     300 GB |                 300 GB |
| **Planning total**                                                           |               **2,380 GB** |           **3,180 GB** |

Request 3,200 GB, rounding the larger total upward. The production growth
allowance retains all current hosts instead of assuming that unrelated live
workloads will move or that existing free CPU is sufficient. The staging
foundation allowance similarly avoids depending on immediate Pod repacking.

The three replacement hosts are an explicit operating allowance, not a hard
GKE limit. Autopilot manages surge size; additional simultaneous maintenance,
new node pools, unrelated workload growth or disk expansion requires another
headroom check. Do not increase this quota repeatedly to make a failing test
pass. Stop new staging admission and settle existing work if the observed
inventory no longer fits the plan. A granted SSD quota also does not prove
CPU, address, physical-resource availability or the migration acceptance gates.

## Owners and verification

- [Live-policy and physical-pool limit owner](../../../deploy/studio-server/scripts/lib/execution-autoscaler.mjs): `executionPoolLimit` adds the existing steady and surge allowances.
- [Shared pool handoff owner](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/execution-pool-resources.mjs): predecessor and candidate owners remain within that limit.
- [Required host separation](../../../deploy/studio-server/helm/templates/_pod.tpl): execution anti-affinity applies to the component, not just one pool.
- [Provider values and storage](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/qualification/provider-gate.mjs): the live resource envelope, 2 GiB PostgreSQL/MinIO claims and selected storage class remain authoritative.
- [Google disk-quota definitions](https://docs.cloud.google.com/compute/resource-usage#disk_quotas): balanced disks consume SSD quota; standard disks use a different quota.
- [Autopilot surge behavior](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/cluster-upgrades-autopilot#surge_upgrades): replacement nodes require additional quota.

Private evidence is under
`artifacts/staging-migration-20261202/private/quota-sizing/`: timestamped live
inventories, the exact operation, rendered three/six/fourteen-worker scenarios,
calculation and quota request receipts. No workload was created for this study.

The existing quota preference was updated with its ETag and an explicit field
mask. Service, quota ID, region and other preferences were preserved; no safety
checks were disabled. API validation requires the unchanged service identity
and a human contact for increases. Attribute API quota to the authorized target
project with `x-goog-user-project`, rather than Cloud SDK's shared consumer.
Reconcile an unsuccessful request by reading the exact preference before
attempting another change.
