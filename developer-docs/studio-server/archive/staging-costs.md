# Staging's idle footprint

The reusable staging foundation stays available in the dedicated
`wartime-storyteller/europe-central2/rivet-staging` Autopilot cluster. Keep its
Gateway/TLS and independent cleanup service available between releases. Actual
qualification actors and application capacity belong to the existing guarded
release lifecycle; do not replace it with permanently running spare actors.

## Certificate-controller requests

The initial cert-manager installation omitted resource requests. Autopilot
therefore reserved 500m CPU and 2 GiB RAM for each of its controller, CA injector
and webhook, although the twelve hours observed on December 2, 2026, included
the hosted migration qualifications and peaked below 4 millicores and 28 MiB
per container. One-minute Monitoring samples can miss shorter peaks.

[staging-cert-manager.values.yaml](../../../deploy/studio-server/examples/staging-cert-manager.values.yaml)
sets each request to 50m CPU and 128 MiB RAM, while retaining the existing 1 GiB
ephemeral-storage allowance. CPU and RAM limits remain unset, preserving the
ability to burst during certificate issuance. Keep one replica of each
component and the existing namespace-scoped leader election and CRD settings.

Apply the profile to the already reviewed chart version, without upgrading the
chart or replacing other installation values. The December 2 installation uses
cert-manager `v1.21.3`:

```powershell
helm upgrade cert-manager oci://quay.io/jetstack/charts/cert-manager `
  --version v1.21.3 --namespace cert-manager `
  --kube-context gke_wartime-storyteller_europe-central2_rivet-staging `
  --reuse-values --values deploy/studio-server/examples/staging-cert-manager.values.yaml `
  --atomic --wait --timeout 5m
```

Before application, compare renders using the current values and the same pinned
chart: only the three Deployment containers' resource requests may change.
Confirm the staging cluster UID and that no qualification is active. Afterward,
verify admitted requests, all three ready Deployments, a disposable certificate
issuance, Gateway HTTPS and the existing janitor heartbeat. Keep the original
values and release revision for recovery; inspect an uncertain Helm result
before repeating any mutation.

Applied and verified on December 2, 2026, as cert-manager Helm revision 3,
without changing chart version `v1.21.3`. The downloaded chart reproduced all
47 installed manifest objects; the proposed render changed only the three
resource-request blocks. All three new Pods admitted the requested values,
became ready with zero restarts, and retained unrestricted CPU/RAM bursting.
A disposable SelfSigned Issuer and Certificate exercised admission and actual
certificate issuance; their resources and Secret were removed with UID checks.
Gateway HTTPS and the source-owned exact-driver janitor health check passed.

| Always-running workload | Previous CPU / RAM request | Current CPU / RAM request |
| ----------------------- | -------------------------- | ------------------------- |
| Certificate controller  | 500m / 2 GiB               | 50m / 128 MiB             |
| CA injector             | 500m / 2 GiB               | 50m / 128 MiB             |
| Certificate webhook     | 500m / 2 GiB               | 50m / 128 MiB             |
| Independent janitor     | 50m / 128 MiB              | 50m / 128 MiB             |
| Total foundation        | 1550m / 6.125 GiB          | 200m / 512 MiB            |

This removes 1.35 vCPU and 5.625 GiB of continuous requested capacity, not a
measured invoice amount. It does not reduce the execution capacity used during
qualification, add a hard CPU cap, or shorten any safety deadline. No full
rollout timing claim is made by the focused certificate checks. Private before/
after resource, usage and validation receipts are under
`artifacts/staging-migration-20261202/private/cost-20261202/`.

## Boundaries and costs

The janitor already requests only 50m CPU and 128 MiB RAM. Preserve its resource
limits, identity, cleanup deadlines and ownership checks. Do not resize GKE's
system Pods or balloon Pods; general-purpose Autopilot bills workload requests,
not unallocated node capacity. See [GKE pricing](https://cloud.google.com/kubernetes-engine/pricing)
and [Autopilot resource requests](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/autopilot-resource-requests).

There are no application PVCs in the fresh-bootstrap state following migration.
The new evidence bucket held about 30 MiB of live objects at the December 2
inspection; preserve archived recovery data and operation receipts. A later ordinary release
can retain its application and volumes for faster reuse; account for that
separately from the four-Pod foundation. Keep the existing small staging execution
profile and measured qualification resource settings until a change has its own
evidence. Production requests, limits, scaling and storage are outside this profile.

Small workload requests do not remove the cluster-management fee, Gateway/load
balancer, NAT, public-address or evidence-storage charges. Describe estimates as
list-price estimates with explicit region/credits, not verified invoice savings.

## Staging nodes on demand

On December 3, 2026, `rivet-staging` in `wartime-storyteller/europe-central2`
switched its Autopilot general-purpose profile from the default (`NONE`) to
`NO_PERFORMANCE`. This disables proactive node provisioning and keeps
on-demand autoscaling enabled. The staging cluster and its retained application
stay online. This is a staging cluster setting. Production's cluster profile,
resource requests, and the regional 100-vCPU quota were unchanged.

With the staging application absent, the 15 minutes before the update had nine
distinct staging VM insert requests and eleven deletes. The 15 minutes after
the update completed had no inserts and one delete. Shared regional CPU
allocation ranged from 74–98 before and 58–62 afterward. Four staging
foundation Pods and six production Rivet Pods remained ready in the sampled
checks. The shared counter also includes other applications. These numbers do
not establish a billing reduction or the idle footprint of retained staging.

In the [first qualification on this profile](https://github.com/valerypopoff/rivet2.0/actions/runs/47083598422),
the staging actor was ready 157 seconds after the first scale-up decision.
All five replacement execution Pods became ready within 4 minutes 58 seconds
of creation. Regional allocation briefly reached 100/100, and Google denied
sixteen distinct staging VM insertions before placement completed. The normal
handoff and cleanup passed. Future runs still need a fresh quota check and the
full scheduling, continuity, and settlement checks. If cold provisioning
becomes a recurring blocker, compare staging-only node requests and time to
readiness before considering a return to the previous profile.
