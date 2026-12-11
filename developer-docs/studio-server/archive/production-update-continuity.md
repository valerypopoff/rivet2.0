# Bounded production request continuity

Hosted provider jobs explicitly select the checksum-verified Helm version from
`lib/k8s-tools.mjs` before cloud authentication. Runner-supplied Helm 4 rejects
the deployment's Helm 3 `list --all` command; the November 6 production attempt
stopped at that read-only boundary after successful staging qualification.
An inspected production-only recovery can retain that exact qualification and
select the supported toolchain after confirming unchanged production and closing
the failed attempt's owned bookkeeping lock. It must still pass fresh preflight
and checkpoint capacity checks; do not rebuild images or repeat staging merely
to correct the operator tool environment.

Status: implemented as an **opt-in repository contract**. Local tests and renders
do not qualify a GKE release. No new provider certificate has been produced and
production has not been changed by this implementation. The
[delivery plan](production-update-continuity-plan.md) retains the exact-image
qualification, publication and production activation gates.

The October 31 essential rollout scope is one successful regional qualification,
the first observed protected production update, the documented ordinary update
path, and verified cleanup. A manufactured second source release and second
cloud campaign are deferred until a real subsequent release. This changes the
delivery scope, not the 300-second qualification or production preflight gates.

The ordinary release gate now uses focused request-continuity qualification even
for first adoption. That first test still covers policy adoption, the temporary
bridge and return handoff, plus the ordinary rolling update, accepted work and
complete 300-second responses. The focused test observes proxy replacement in
that actual update, omits the developer-service shutdown/browser-recovery
experiment and folds policy/floor evidence into the same rollout. It uses nine
long requests for first adoption, twelve for a protected proxy replacement with a
one-replica floor, and six for a protected replacement with a redundant floor.
An unchanged proxy template needs three. Full autoscaling stress and the
extra duration matrix are separately configured tests; developer overlap retains its own full
suite. See [test depth](automated-runtime-qualification.md#automatic-test-depth).
Local regressions do not qualify a release or authorize a cloud attempt.

The latest setup repair adds the missing staging-control Pod GET to a versioned
administrator Role and probes required access as CI before taking the shared
lock, including actor creation/exec/cleanup access. Unresolved operation records
also fail before locking and are rechecked after acquisition. Setup verifies
the exact applied cleanup-worker image/code before exporting success.
Pre-operation failures preserve private diagnostics and can close only a
verified owned lock with no admitted work; uncertain writes stay fenced. The
workflow now requires deployment configuration as an environment secret. The
live Role patch and environment-secret migration remain separate installation
steps; local validation neither applies them nor qualifies an image. See
[hosted setup](automated-runtime-qualification.md) for rendering and recovery.

An earlier temporary staging attempt failed before application deployment: PostgreSQL
initialized at the CSI mount root and rejected its `lost+found` directory.
The fixture now sets `PGDATA` to a child directory. Cleanup also distinguishes
GKE's automatic `ingress:true` annotation on a ClusterIP dependency Service
from an explicit pending NEG: it permits the status-less automatic annotation
only when a fresh namespace Ingress list is empty. Explicit ports, existing NEG
status, unknown intent, failed reads and any Ingress still require the complete
NEG inventory. Actor and janitor roles include read-only Ingress discovery.
These repairs do not qualify the failed images or authorize a production update.
Private terminal diagnostics retain up to four error causes (names/messages
only), so qualification wrappers preserve the underlying transport failure.
Command-output/environment fields and other error properties are not serialized.

Kubernetes JSON transport errors now retain safe Status reasons, bounded cause
fields and audit IDs without logging raw response/cause messages, which can echo
submitted values. HTTP status, reason and audit ID are included in the primary
error message; direct reporters can also use `kubernetesStatus` and `auditId`.
The same error helper is packaged into the embedded autoscaler runtime and the
isolated response-reset client. Its dependency is covered by autoscaler package
startup and image-input classification checks. Read throttling remains bounded
and resource writes are not automatically replayed.

The narrowed campaign closed after three failed staging attempts, with zero
successful qualifications and zero production serving updates. Child and parent
resource cleanup, temporary access removal, evidence transfer and restoration of
the original quota were verified. The repaired source still needs review/CI,
exact-image qualification and the first observed production transition.

The first retained-cluster test then failed during frontend preparation, before
upgrade/autoscaling or production deployment. Regional Compute reported healthy
proxy endpoints while the Gateway's standalone NEG Pod gates remained
`True/LoadBalancerNegWithoutHealthCheck`. Requiring the different
`LoadBalancerNegReady` reason rejected that valid regional attachment. The
repair below requires actual endpoint health instead. The actor was subsequently
evicted during scale-down; normal fixture deletion had completed, and independent
resource/writer absence plus the retained janitor verified cleanup before the
failed workflow and its exact lock were closed. This attempt produced no
qualification certificate. Admissions remain disabled until a new approved test.

The second retained test verified regional frontend health and seeded its
synthetic project, then failed the staging dummy-OAuth login with HTTP403. The
provider omitted its deployment-owned forwarding peers, so the load balancer's
address was not resolved to the allowed public test client. This is repaired by
explicit proxy-subnet/frontend trust, without broadening the client allowlist.
Its50 tracked resources were verified absent; an idle actor was closed after
diagnostics preservation because the old exec client waited beyond process exit.
The exec status channel now terminates that wait. This failed test produced no
qualification certificate or production update. A new paid operation needs its
own allowance after the repaired source/image gates.

The third retained test passed preparation, including real regional health,
client provenance and dummy OAuth. Upgrade then stopped before public handoff:
Autopilot admitted the requested 900-second bridge termination grace as 600
seconds while preserving its 660-second preStop. The strict specification check
correctly rejected that unsafe combination. The replacement profile below fits
600 seconds, and bridge creation now performs server-side dry-run admission
before freezing HPA or creating any bridge resources. This check needs the
deployer's existing namespace create permission; read-only inspection does not
invoke it. A dry run is admission evidence, not request-continuity qualification.
New exact-image GKE qualification remains required; production was not updated.

## Normal release process

Use **Release Rivet** with an existing successful main Build Images run. CI
qualifies those immutable images in a reusable isolated staging cluster, publishes
the exact certificate and invokes the normal production command once through
the protected production environment. That command owns fresh live checks, the
online recovery checkpoint, rollout, short application acceptance and journaled
recovery. There is no separate production-readiness job or repeated cloud setup.
See [automated qualification](automated-runtime-qualification.md) for runner
configuration and focused continuity gate (or explicitly configured full stress
test). A recurring
staging budget and one-time installation are still needed; the closed temporary
campaign grants no new cloud authority.

First activation still requires a successful focused GKE qualification and the
observed temporary proxy bridge below. A later change to the proxy Pod template
also uses that bridge when the installed or proposed HPA floor is one. With
standalone NEGs a replacement can be Kubernetes Ready while the regional load
balancer still reports only the departing endpoint as healthy. Before applying
templates, the updater must establish and drain traffic onto the verified bridge.
Before returning traffic it must verify the replacement pool. Both transitions
retain the existing ownership checks, public route probes and drain windows.
An HPA-only change leaves an unchanged proxy template on its normal route.
No manufactured second release or second campaign is required to finish
the first rollout. Requests beyond 300 seconds may be interrupted as agreed.

Ordinary updates do not create image-warmup or synthetic scheduler Jobs. Actual
replacement Pods supply the scheduling, image-pull and readiness checks; serving
headroom and drain checks still gate retirement. See
[replacement readiness](deployment-operations.md#replacement-readiness-without-warmup-jobs).
Legacy warmup Jobs with unresolved cleanup still block recovery. Removing this
optimization does not change the proxy bridge or the 300-second protection.

Deterministic startup errors are caught by packaged-command smoke checks before
staging, and by a narrow read-only fatal-startup observer during staging. An
aborted provider phase now stops and awaits its owned Helm/kubectl clients before
settlement; it does not shorten request draining or replay uncertain changes.
CI reports the failed phase immediately and continues verified cleanup. See
[fast failure](automated-runtime-qualification.md#fast-failure-before-and-during-staging).

Focused acceptance retains healthy autoscaler growth within approved bounds,
rather than requiring exactly two final proxies or seven total Pods. The test
and provider evidence validate observed per-role counts, complete replacement,
current images and readiness. Unchanged proxy templates may have HPA-driven Pod
membership changes while retaining their Deployment/template identity and live
regional health. This removes an idle scale-down wait, not a request-drain or
serving-capacity check.

The proxy headroom guard also permits terminating predecessors beyond the native
surge limit. They never count as ready capacity, and their CPU demand remains in
the headroom calculation. This corrects a guard rejection of normal rolling-update
overlap without weakening request completion, draining or the ready baseline.
Known-stopped terminating containers need no further CPU sample, and earlier HPA
draining is excluded from the focused test's starting pool and retirement proof.
Live or unknown containers still require metrics, and final acceptance still
requires every proxy settled and healthy.
See [headroom semantics](deployment-operations.md#ordinary-seven-pod-qualification-and-headroom).

While candidate execution Pods are starting, the retirement guard first checks
their exact StatefulSet identity, observed generation and Ready replica count
using a read-only GET. It defers the paired per-Pod exec sampling until that
controller reports its requested capacity ready. This avoids repeatedly starting
metrics-reader processes during cold growth. The counter is only a precheck:
the full fresh inventory, routing, image, incarnation, CPU and admission-capacity
proof must still pass before any withdrawal. The existing five-minute observation
limit, physical pool bound and failure behavior remain unchanged.

A candidate readiness timeout includes its last unmet condition in the existing
private provider phase error log. The observation records the UTC time, candidate
StatefulSet UID, generation and observed generation, and requested and Ready
replica counts. Missing counters are null. For a Pod condition it identifies the
Pod and whether it was absent, terminating, unready, unrouted, or lacked a
confirmed revision. A pending paired CPU sample retains the sampler's reason;
insufficient headroom includes the required replica count. Use the observation
time to correlate existing autoscaler and Kubernetes events. The timeout uses
reads already made by the guard and neither samples again nor writes on each poll.
During initial readiness, a missing or lagging observed generation defers the Pod
and routing reads until the StatefulSet controller has observed the target
generation. The final verification still checks the serving floor on each observation.
The confirmation GET after Pod checks must identify a live candidate with the
same release owner and update strategy. A terminating controller cannot prove
readiness even while its Pods still serve. During read-only transition waits,
a classified transient controller, Pod or candidate EndpointSlice GET (such as a 429)
can be reobserved within the original deadline. Access denial, malformed responses,
identity loss and write errors still stop the transition.
A successful observation that returns too late still fails and retains any
preceding unmet condition in the private timeout diagnostic.
Polling sleeps within the remaining transition deadline.
Identity changes, stale OnDelete Pods, and loss of the serving floor still fail
immediately with their original errors.

Hosted attempt `47275287428` failed its candidate-readiness observation; the
predecessor execution owners were retained and production was not deployed.
Its failed settlement also overlapped a candidate's supervisor startup/readiness
transition. These failures remain failed evidence; the observer repairs require
fresh hosted qualification before production deployment.
The complete local rollout-source gate and native provider contracts passed
with the unchanged toolchain pins and timeouts. Those checks do not replace
the pending provider qualification or production acceptance.

During an ordinary protected update, external node eviction can temporarily
reduce proxy capacity while a replacement starts. Before retiring another owner,
the proxy guard observes recovery for at most five minutes (or its shorter
configured timeout). It proceeds only after both the Deployment's available
replicas and the current healthy endpoint count meet the configured floor,
with one proxy/zone for the one-proxy compact profile, or two proxies/zones for
the existing two-proxy compact profile. The wait does not lower that floor
or restart a rollout action.

Each observation rechecks the lease, captured resource identities, routing,
public readiness, actual regional endpoint health and drain protection. At least
one current healthy endpoint must remain while waiting. Public request errors,
invalid backend evidence, lost owners and expired leases fail immediately;
unrecovered capacity fails at the observation deadline. Final settled acceptance
still requires the full current pool healthy. The local adapter regression
covers replacement recovery, persistent capacity loss and failures during the
wait; the failed cloud attempt is not qualification evidence for this repair.
The regional observer's aggregate health flag requires two healthy zones; loss
of that redundancy can wait only while a fresh, owned current endpoint is still
healthy. The current serving floor and its configured zone requirement must
recover before the guard returns; a one-proxy profile needs one actual healthy
current-Pod endpoint and does not claim two-zone redundancy. Zero healthy endpoints and invalid provider identities remain
immediate failures.

The focused traffic observer and certificate accept a transient single Ready
proxy while recovery is pending. They continue to require successful public
requests and at least one Ready proxy; execution still requires two Ready owners.
The retirement guard waits for the configured one- or two-proxy minimum before
advancing, and final acceptance requires the full current pool healthy. One-proxy
rollouts preserve zero unavailable and one surge, and a `minAvailable: 1` PDB
protects the sole endpoint from voluntary eviction. Full stress qualification
retains its separate two-proxy observation floor. Recovery, zero-capacity rejection and final capacity are covered in the
early source checks and report validation, without another polling phase.

### Long-probe cutoff after rollout

`longProbeCutoff: "after-rollout"` is an installation-owned acceptance policy,
independent of proxy replica count. The workflow closes new long-probe admission
as soon as the owned rollout has finished, before subsequent verification reads.
The adapter's bound `stop-long` marker leaves short health observation active and
never cancels an accepted five-minute request. The final after stage still
requires complete responses, recordings, exact request/correlation identities,
actual observer exit and scoped fixture cleanup. Failure is not hidden by the
cutoff. See [deployment operations](deployment-operations.md) for bundle activation
and recovery; source/local tests alone do not activate the production adapter.

### Routing verification during updates

The isolated continuity fixture completes its runtime timeout configuration before
starting protected traffic. That setup PATCH can reload Nginx; it is not part of
the version rollout. Its existing per-proxy configuration check still runs, and
all request failures after the observation window starts remain disqualifying.
There is no additional warmup batch, ignored failure or POST retry. The source
gate covers this ordering with a real HTTP regression before image builds.

HTTPRoute comparisons accept equivalent backend references: omitted `group`,
`kind`, `namespace` and `weight` mean the core API group, `Service`, the route's
namespace and weight `1`. These are the documented
[Gateway API reference defaults](https://github.com/kubernetes-sigs/gateway-api/blob/v1.4.0/apis/v1/object_reference_types.go)
and [weight default](https://github.com/kubernetes-sigs/gateway-api/blob/v1.4.0/apis/v1/shared_types.go).
The same comparison applies after writes, during recovery, on return to the
normal proxy pool and before bridge cleanup. Recorded intents and submitted
objects keep their original representation; an uncertain write is observed,
never replayed to resolve a default-field difference.

Actual destination, API group/kind, namespace, port, traffic weight, match,
filter and ownership changes still block the transition. Non-route resources,
health, request completion and draining retain their existing checks. The local
Kubernetes fixtures apply route defaults on create and patch, covering the
previous GKE failure without a cloud run. This repair does not qualify the failed
release or authorize another staging attempt.

The local supervisor retirement fixture waits for the API's withdrawal
acknowledgement before inspecting its state. Supervisor `/readyz` becomes `503`
before that asynchronous child command finishes; readiness withdrawal alone is
not an acknowledgement. The fixture still checks that accepted work outlives the
forced-shutdown grace and that the executor drains before the API.

## Contract and configuration

### December 5 return-handoff deadline

In [staging run 47514162473](https://github.com/valerypopoff/rivet2.0/actions/runs/47514162473), all three requests began at 12:06:17.596 UTC and reached the same execution Pod. The table pairs the verified actor receipt with the Pod's exclusive fixture start markers, the three recording rows for that endpoint and interval, and staging proxy access records. The two completed responses carried their matching recording correlation IDs. The remaining recording matched the third invocation by elimination.

| Transport     | Client start to fixture start (separate clocks) | Recorded run duration | Client result              | Proxy status |
| ------------- | ----------------------------------------------: | --------------------: | -------------------------- | -----------: |
| Fresh HTTP/1  |                                         5.384 s |  300.371 s, succeeded | Aborted at 300.004 s       |          499 |
| Reused HTTP/1 |                                         0.196 s |  295.220 s, succeeded | Full response at 295.309 s |          200 |
| HTTP/2        |                                         2.993 s |  297.979 s, succeeded | Full response at 298.093 s |          200 |

The client deadline includes the time before the 295-second fixture delay begins. The failed run's duration exceeded 300 seconds even on the server clock. The proxy observed the client disconnect, and no complete response reached that client. The partial evidence does not attribute the time before the fixture started to worker startup, queueing, or any single component. A workflow completing later cannot retroactively satisfy request continuity.

The staging probe now keeps the fixture Pod's timestamp as `executionStartedAt` alongside `acceptedAt`, the observer-clock time used by the existing disruption guard. It records the HTTP status and elapsed time when the client receives headers, independently of complete-body validation. No production request instrumentation, extra workload traffic, retry or deadline change is involved. Compare all three requests from the same boundary before proposing an infrastructure change.

Following this incident, focused staging uses separate [handoff and five-minute checks](automated-runtime-qualification.md). The handoff passes only when the original client receives the full payload across the observed change. The deadline batch runs once on the settled candidate. An overrun in that batch is a timing failure and cannot be attributed to a simultaneous route change. The failed December 5 qualification keeps its original result.

The protected envelope is a published product request completing within 300
seconds, including its complete response body. Published web apps, accepted
actions, schedules and recordings retain their existing runtime ownership and
drain contracts. This does not introduce a blanket workflow/job cancellation
limit. Requests exceeding 300 seconds may be interrupted by an update.

The optional `helm/overlays/gke-proxy-continuity.yaml` selects:

| Setting                       |       Value |
| ----------------------------- | ----------: |
| Protected request             | 300 seconds |
| Actual regional backend drain | 360 seconds |
| Initial propagation allowance |  60 seconds |
| Proxy preStop                 | 420 seconds |
| Proxy pod termination grace   | 600 seconds |

The LB drain must cover the 300-second request plus the propagation allowance;
preStop covers drain plus propagation. Grace also covers the existing
120-second proxy shutdown budget and 25-second finalization margin (565 seconds
minimum for this profile). The 600-second setting leaves additional headroom
and fits the observed Autopilot admission limit. Google's [Autopilot upgrade
documentation](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/cluster-upgrades-autopilot)
also describes a 600-second termination limit during node draining. Increasing
propagation requires rechecking every timing inequality and actual admission;
do not accept a provider-shortened lifetime or omit failed probe results.

`lifecycle.proxy.preStopDelaySeconds` and
`lifecycle.proxy.terminationGracePeriodSeconds` inherit their global fields only
when absent. Explicit invalid/null/zero overrides cannot silently inherit a
longer value. Other serving tiers keep their existing lifecycle. Normal proxy/web
readiness stabilization remains independent of drain time.

Use the existing compact regional GKE runtime/autoscaling overlays first, then
the continuity overlay, then installation values. The installation must explicitly
set all five fields under `requestContinuity`: `routeName`, `backendPolicyName`,
`gatewayName`, `gcpProject`, and `gcpRegion`. They identify existing installation
resources; the chart does not take ownership of them. A rendered ConfigMap carries
the normalized timing profile and these identities into the rollout coordinator.

The reviewed policy example is
`deploy/studio-server/examples/gke-proxy-continuity.policy.example.yaml`.
Preserve the installation's timeout, health, target and other policy settings.
The coordinator changes only the drain field on its captured policy and restores
its own metadata after transition. It preserves the request timeout (normally
3600 seconds). See Google's
[draining guidance](https://docs.cloud.google.com/kubernetes-engine/docs/troubleshooting/load-balancing)
and [Gateway policy reference](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/configure-gateway-resources).

First adoption supports the qualified **single-container proxy**,
an unchanged proxy HPA policy, one explicit HTTPS hostname, one Gateway parent,
and route rules that each target the normal proxy Service. Proxy exporters,
multi-backend/shared or mirrored route rules, unknown Service ports and existing response-header modifiers fail
before mutation. They need their own reviewed transition and qualification.

Inspection and preparation validate the same ingress ownership and routing.
The bridge-specific HPA checks apply on first adoption and when replacing a
protected proxy with an installed or target minimum of one. A qualified update
with an unchanged proxy template can still change the HPA minimum from two to
one without a preparatory live HPA patch.
Current Pods and the Deployment template must retain their protected lifecycle,
and both the installed backend policy and actual Compute backend must retain
the required draining period. Routing, HPA target identity, serving capacity,
NEG health and request-completion requirements still apply. Local regressions
cover this boundary; they do not change previously qualified tooling or live GCP.
Installed-state settlement accepts an already-applied proxy HPA policy only when
its whole normalized specification matches the qualified target and retains the
same release-owned Deployment target. That same inventory must prove healthy
capacity at its live bounds. Saved Helm values/history are never edited to
manufacture agreement. Normal/final settlement keeps its exact rendered policy.

## Read-only preflight

The ordinary deployment command and `--preflight-only` inspect the actual
namespace, route, policy, Gateway, Service, proxy Deployment, HPA, running pods,
NEG health, and regional Compute backend. They check each running proxy's
generated Nginx timeout include. `proxyReadTimeoutSeconds` must already be at
least **360** seconds; the default 180-second idle timeout cannot qualify a
five-minute response. This setting remains installation-owned and is not silently
rewritten in production. The isolated fixture sets it to 3600 using its own
revision-aware settings API and waits for all original proxies to reload it.

Compute observations require read access to regional backend services and their
health. Every current proxy must match a unique healthy endpoint IP/target-port
in its exact Service NEG, with a fresh observation, backend identity and zonal
redundancy. Healthy old/surplus endpoints cannot cover an unhealthy replacement.
`LoadBalancerNegWithoutHealthCheck` is accepted only with this independent
Compute proof; Pod readiness alone and `LoadBalancerNegTimeout` never suffice.
Frontend preparation, proxy HPA, bridge handoff and optional control-topology
transfer share this check. Readiness polls wait for a complete endpoint set;
ambiguous backend discovery and denied Compute reads fail before handoff.
See [standalone NEG readiness](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/standalone-neg).
Provider-gate construction requires the staging project's region even for a
local render-only fixture, so tests must supply that installation identity too.
The provider's HPA frontend snapshot uses the same regional wait/check as initial
admission, including standalone NEG conditions and exact current endpoints.
GCP observations are authenticated separately from Kubernetes. Local
operators use `gcloud auth print-access-token` (optionally a reviewed
`RIVET_GCLOUD_BIN` launcher); in-cluster staging uses its existing metadata
identity. Credentials and raw templates are not included in preflight reports.
`request-continuity-preflight.json` records only the normalized profile, UIDs and
observed backend drain. Acceptance and non-replaying verification repeat the live
checks, require protected normal pods plus matching desired/actual drain, and save
`request-continuity-acceptance.json`. An adopted installation's drift is rejected
at preflight rather than treated as an uncertified first transition. All routes
to the public proxy Service must be covered by the single-route handoff; adopted
network identities cannot silently change. Recovery uses the existing exact `--resume-ha` journal
instead of treating its own temporary route as a new installation baseline.

## First transition and recovery

Changing a Deployment does not extend the lifetime of old pods. The existing
deployment journal therefore owns a temporary ingress handoff before Helm can
change templates:

1. Capture the predecessor's exact immutable proxy template and network UIDs.
   Refuse plaintext proxy credentials in journaled templates. Pause the existing
   proxy HPA's scale-down policy using UID/resourceVersion tests and temporarily
   raise its minimum to the approved maximum (four). Wait for that normal capacity.
   The operator records its freeze intent and rereads the HPA. One atomic JSON
   patch tests its UID, supplies the observed resourceVersion to Kubernetes
   storage, and sets both the policy and the operation annotation. Only an
   explicit stale-version conflict permits a second attempt. The new read must
   show the same owner and configuration, with only a status/version change,
   and the lease and deadline must still hold. A timeout or generic rejection
   never authorizes another write. A read can confirm a lost freeze reply only
   when the full expected configuration and this operation's annotation match.
   An old, unmarked freeze stays quarantined for inspection.
2. Create a distinct four-proxy bridge at the same approved HPA ceiling, Service, backend policy, health policy,
   narrow probe route and PDB. Rebind peer placement selectors to bridge labels.
   Keep the captured installation settings but use the exact candidate proxy
   image from the rendered release, pinned by digest. Cloning the predecessor's
   image would leave its old connection policy serving throughout API retirement
   and bypass the candidate's rollout fix. The candidate image is part of the
   transition configuration digest; recovery cannot substitute another image.
   Wait for the bridge Service's regional NEGs **before creating its pods**, then
   require all four proxies ready, positive NEG health, at least two nodes/zones
   and the protected lifecycle. Preserve unrelated placement selector constraints.
3. Extend the normal backend's drain, observe actual Compute state, and require a
   continuous propagation window through the bridge probe route.
4. Change route weights while retaining both backend references and the old
   normal pods. Confirm public routing and provider drain continuously for a
   full protected-request-plus-propagation quiet window (300 + 60 = 360 seconds
   for the starting profile). Lost routing or drain confirmation resets that
   window. Only then prepare/apply candidate templates and
   execute the existing accepted-work retirement protocol.
5. After normal candidate settlement, confirm four healthy protected normal
   proxies. Keep the temporary HPA floor and scale-down pause through Helm's
   template update. Return route weights to normal and observe
   another full 360-second quiet window. Restore the original route specification,
   retain the longer backend drain, then let Helm restore the original HPA policy
   before removing only exact owned bridge UIDs. After observing the original
   HPA policy, the operator records its intent to release the marker and removes
   only its own annotation under UID and version guards. This prevents idle normal-pool
   metrics from shrinking capacity just before traffic returns.
6. Recheck ordinary settlement before completing the release journal.

During step 5 the temporary Helm overlay records the original HPA minimum in
`autoscaling.proxy.handoffFromMinReplicas`. The HPA itself remains pinned at
its ceiling with scale-down disabled. Helm validates compact zone placement
against the captured minimum: one zone for a normal minimum of one, two for a
minimum of two. The regional three-zone policy and live two-zone handoff checks
are unchanged. The operator drops the entire overlay on restoration. Do not set
this field in installation values. On resume it must match the operation's
captured HPA. Older journaled overlays still use the original recovery checks.

Staging run 47383712913 reached the serving bridge, then Helm rejected the
candidate before replacing owners because it interpreted the temporary four
as a permanent two-zone requirement. The compact chart regression in
`request-continuity.test.mjs` exercises both steady-state minimums, the held HPA,
restoration and rejection of under-protected configurations without a cluster.

During either handoff the frozen four-replica floor still applies after initial
readiness. Each sample must show the required Deployment availability and
current healthy endpoints for the pinned proxy image across two zones. The
Service UID used for each Compute read must match the journal, including the
original Service used to confirm draining. A late sample cannot complete a
propagation or drain window.

Saving the route-change intent can wait for staging test requests. Before
dispatching each route patch, the operator rechecks the lease, destination
health, drain and public route marker. On the outbound switch the marker comes
from the bridge probe. On return, public traffic must still reach the bridge
while the normal pool independently proves readiness. A failed check leaves
the serving route in place and keeps the recorded intent for inspection.
The patch uses the latest route resource version if only Gateway status and
its bookkeeping changed during qualification. An ownership, configuration or
other metadata change stops the switch. A dispatched patch is never retried
on an uncertain result.

The 360-second backend drain remains a configured upper bound; it is not an
additional mandatory handoff sleep. Proxy preStop/grace remain 420/600 seconds.
The shorter handoff is a repository change requiring the first focused regional
qualification, not a measured routing guarantee from the failed campaign.

The bridge adds four temporary proxies. Raising the normal pool to four can
add three more from a single replica or two from a two-replica baseline, in
addition to native rollout surges and execution autoscaling. Size
the reviewed staging/production capacity allowance for that overlap. A scheduling
or readiness timeout retains serving owners rather than deleting capacity to
make space. Per-stage deployment deadlines and the external staging expiry must
cover the two drain windows, candidate image pulls, 600-second pod termination,
accepted work, qualification requests and cleanup.
Use **`--timeout 20m` or longer** for this profile to allow scheduling and stage
headroom. Each stage deadline must exceed drain, propagation and pod termination
grace. The legacy 15-minute default satisfies that minimum with the 600-second
grace; the qualification workflow derives its longer deadline from the profile.

The journal records creation, route/policy/HPA writes and deletion intents before
dispatch. It verifies namespace and owner lifetimes, latest owned network state,
bridge specs and public health while progressing. A lost acknowledged write is
resolved by reading its exact result. An unapplied/foreign/unknown write is not
replayed. An interrupted deletion is observed; a same-name replacement is never
deleted. An unfinished bridge prevents automatic preflight abandonment.
Thirty-second heartbeats renew the 120-second journal lease while five-minute
request observations wait. These observations run after the durable checkpoint
acknowledges, outside the serialized journal-write queue; the next routing,
template or retirement command still waits for them. Heartbeats do not start
duplicate request cohorts, and remain active through initial and completion
observations. Autoscaler preflight recovery requires the proxy handoff to be
settled as well as replacement preparation.
If an older installed controller already marked an untouched preflight complete
with a pending handoff, admission retains it as recovery-only. The original
`--resume-ha` token and unchanged configuration are required to reclaim it;
competing operation modes cannot replace the journal or its bridge identities.
Lost return-route acknowledgements recover from the latest recorded write intent
even if the phase checkpoint was not saved. If Helm stores the temporary
four-proxy minimum, ordinary-layout admission normalizes a copy only for an
unfinished operation with the exact journal token, release, configuration and
profile. Raw installed values and live HPA identity/specification checks remain
unchanged. Already-protected updates validate the same baseline contract under
the owned lease even though they create no bridge.

If a release stops, retain its journal and serving pools, inspect its recorded
token/state and use the existing exact recovery route. Do not delete the bridge,
restore an old route, unpause HPA or retry an execution POST by hand merely to
clear a timeout. Zero-weight backend references follow
[Gateway traffic-splitting semantics](https://gateway-api.sigs.k8s.io/guides/user-guides/traffic-splitting/);
the exact regional provider behavior must still pass qualification.

## Provider qualification and evidence

### Execution backend references during withdrawal

HA installs an additional ClusterIP Service named `<execution-service>-connections`.
It selects all execution pools on the same HTTP backend port and sets
`publishNotReadyAddresses: true`. No product proxy, client or route uses its
address. It adds no Pods, replica reservations or external load balancer; its
purpose is to retain the internal backend reference while the public Service
selector or Pod readiness changes. Headless Services do not supply this reference.
Keep it installed through ordinary retirement and autoscaler downscale; the old
backend disappears only after its Pod is removed following accepted-work drain.

The November 8 actual-API diagnostic reproduced a 295-second truncated response
only through the changed Service route. The same backend completed a concurrent
direct response, reported full local socket writes and never received shutdown.
This exposes the rollout's unsafe assumption that removing a backend's last
Service reference preserves established connections. Cilium documents the
[backend-reference removal mechanism](https://github.com/cilium/cilium/issues/23761).
The captured events are consistent with that mechanism; they do not identify
the emitter of a particular TCP reset.

Before the one-time legacy selector handoff, the operator validates the private
Service's UID, selector, backend port and readiness-independent publication,
then observes references to every original owner for a continuous 60 seconds.
It keeps checking those references during the existing 300+60-second public
response barrier. A lost reference stops the operation before unsafe retirement;
there is no automatic Service write replay. The extra initial 60-second
reference observation applies only to the legacy compatibility path. Updated
running images continue to skip that handoff and its waits. Old interrupted
legacy journals without reference protection require inspection, not automatic
adoption of the new guarantee.

The retained-backend diagnostic variant subsequently passed one focused GKE
check with the same affected API image: all five responses completed, including
both 295-second bodies, while the exact reference remained present. Namespace
cleanup and retained staging health were independently verified. This establishes
the repaired condition in that observed scenario, not full release acceptance.
Publish and qualify the final candidate through the ordinary timed staging
rollout before production; do not repeat the unchanged isolated diagnostic.

### Qualification inputs

Put `requestContinuityProfile` in the private settings supplied to
`package-reusable-staging.mjs`, together with the explicit staging `region`:

```json
{
  "protocol": 1,
  "maxProtectedRequestSeconds": 300,
  "backendServiceDrainSeconds": 360,
  "propagationSeconds": 60,
  "proxyPreStopDelaySeconds": 420,
  "proxyTerminationGracePeriodSeconds": 600
}
```

For temporary staging, `RIVET_QUALIFICATION_CONTINUITY_PROFILE` names the reviewed
JSON file. The frozen outer inputs, packaged settings and inner operation must
agree. An adopted installation requires the same target profile on every exact
successor qualification; it cannot fall back to the old short-request suite.
The approved window must be at least two hours and must actually cover the run
and settlement. No previous budget or expiry is inherited.

For a campaign with several qualifications and production windows, reserve the
whole remaining sequence before starting its next paid step. Recheck against
the original approval deadline after any wait for clarification; a later custody
approval does not restart that clock. Show the next stage's latest permitted
start in approval questions whenever it falls before the overall expiry.
If the remaining sequence no longer fits,
close admission, preserve and verify the actual evidence, then clean up the
temporary campaign. Successful builds or local checks do not justify shortening
the approved qualification or cleanup reserves.

The activation request must identify the trusted control host, credential and
Helm-value payloads, setup/cleanup ledger transfers, permitted readers and local
operator sudo access. Keep these files out of actor containers and public
artifacts. Resolve custody questions before starting the bounded cloud window
where possible; retain the actual reply time and immutable payload hashes.

`ProviderRequestContinuity` publishes a dedicated synthetic duration-controlled fixture.
It consumes and validates every body byte and correlates each request with one
successful recording. There are fresh HTTP/1, already pooled HTTP/1 and actually
negotiated HTTP/2 requests before the first backend-policy edit and routing
handoff in both directions, plus late admission, protected
proxy replacement, execution-owner retirement, and observed HPA removal. The
existing cold-proxy scenario runs while developer services are absent. Its
candidate native RollingUpdate is triggered by one UID/resourceVersion-guarded
template annotation patch; no proxy is manually deleted. Its before/after Pod
UIDs and observed termination time are required evidence. Proxy-only acceptance
reuses the live Kubernetes/Compute inspector and does not require absent developer
services to be healthy. The same fixture also
executes 60-, 180- and 295-second requests on all three transports sequentially
before admitting the nominal-300-second cohort across native replacement. Cohorts
settle before the next starts, capping long HTTP fixture demand at three requests
in addition to existing accepted-work and continuous short-traffic probes.
An exclusive, nonce-scoped marker written by each running workflow proves actual
admission on an execution owner before disruption. The observer supports the
combined `backend` container and legacy API/executor containers. Shared mounts
count once; markers on two distinct owners fail duplicate-admission checks.
Admission and disruption boundary times use the observer's clock, so execution
node clock skew cannot reverse their order. Both original execution owners
also receive pinned accepted 315-second background
work; their successful recordings must exist before owner removal. The HPA cohort
is admitted 240 seconds into its real 300-second stabilization window, while all
proxies still serve. Evidence must show every protected request accepted before
and completed after an observed deletion timestamp. Missing that overlap fails
qualification. A fresh Pod snapshot after all admissions must still show every
original proxy present without a deletion timestamp; racing withdrawal fails
instead of certifying requests that reached survivors. The test does not manually
shrink the Deployment or start a replacement cohort on survivors and call it a
drain test. Its deadline covers stabilization in addition to the protected
termination grace and cleanup headroom.

Pinned background admission uses the same enforced per-Pod capacity as ordinary
execution. Continuous public traffic and the protected cohorts can temporarily
occupy all four slots on a targeted original owner, even while other owners have
capacity. In ordinary qualification, the three public transport requests are admitted before withdrawal;
the pinned background run starts after the existing routing-withdrawal barrier
and before the admission fence. It cannot consume the last slot while new public
traffic is still being routed to that owner. Both cooperative owner replacement
and execution-pool replacement use that same boundary, skipping it once fencing
has already been issued during recovery. A failed probe blocks fencing/deletion.
The 315-second background proof starts later in retirement; it adds no new
propagation wait but can extend accepted-work observation by that existing
propagation interval. No admission limit, replica requirement or transport
coverage is changed. The synthetic probe honors `Retry-After` only for HTTP429 with the
application's explicit `execution_capacity_exceeded` code, which means no run
was accepted. All attempts share the existing ten-second admission deadline;
an exhausted deadline still fails. Transport errors, malformed responses,
draining, other HTTP errors and accepted requests are never replayed. Admission
must still succeed on each exact original owner, and its correlated successful
recording must survive retirement. Public request failures remain fatal.

### Storage settlement during retirement

The December 7 audit identified an unjoined event queue and a lost owner binding
between capture and reset execution. Both repairs now reuse the existing
lifecycle and journal: retirement joins event completion after accepted work,
and reset requires the frozen owners from the inspected plan. Local regression
evidence is tracked in
[the governing plan](ci-scheduler-isolation-plan.md#holistic-contract-audit-delivery-blockers).
Release qualification remains separate from these local checks.

The existing private retirement status now carries the additive
`writerSettlementProtocol: 1` capability for the repaired API storage owner.
Only `state: drained` together with that capability establishes the stronger
guarantee: accepted work finished, reference/maintenance writers stopped,
in-flight writes joined and evidence heartbeats stopped, while inspection
can still read the stores. The supervisor publishes the capability only after
the API, executor and any housekeeping handover have completed. Protocol-1
callers remain compatible; absence of the capability cannot authorize a
frozen-data recovery proof. No new HTTP endpoint or authentication rule exists.

The storage owner uses the same drain for planned retirement and final
disposal. A timeout never turns an incomplete drain into success or interrupts
an accepted workflow. Maintenance can leave owned retry/outbox entries pending;
their presence is distinct from a writer still executing.

The checked ownership chain is:

| Writer or owner                                                               | Barrier used before the frozen inventory                                                                                                                                                                                              |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP admission, accepted requests, schedules, runtime-library and bundle jobs | `server.ts` fences admission and joins the existing accepted-work owners before storage drainage.                                                                                                                                     |
| Managed coordinator and reference recovery                                    | `ManagedWorkflowBackend.drain()` waits for initialization, then stops and joins both producers.                                                                                                                                       |
| Retention tasks and object-deletion outbox                                    | That same drain disposes the maintenance owner, cancelling its next timer and joining its active pass. An owned pending retry may remain.                                                                                             |
| Evidence heartbeats, queued evidence, recordings and outcomes                 | Backend drain joins accepted deferred evidence work before stopping heartbeats; the storage composition flushes recordings and outcomes before returning. Disposal reuses that ordering.                                              |
| Workflow-event run completions                                                | After accepted runs finish, `drainWorkflowEventAcceptedWork()` closes and joins the existing completion queue while retaining its stores. Final disposal reuses that join; late callbacks cannot recreate the queue.                  |
| Web-app cancellation requests and acknowledgements                            | The coordinator uses the existing `AcceptedWork` owner to fence and join cancellation SQL. The WebSocket runtime exposes that join to API retirement; final disposal also waits for it before clearing hosts or closing its listener. |
| Separate housekeeping in `singleton-overlap`                                  | The existing supervisor `beforeDrained` releases the housekeeping child and lock before publishing the aggregate result. Split control/execution uses each API's storage drain.                                                       |
| Autoscaler and migration/test Jobs                                            | Shared `drainStagingResources` stops the owned autoscaler and observes terminal Jobs and their Pods before retirement.                                                                                                                |

The data reader uses direct database/object-store inspection, not an HTTP read
that could initialize or backfill data. It retains the existing exclusions for
system observations. Owner membership and incarnations must still match on both
sides of the capture; matching data samples alone do not prove writer settlement.

Focused execution-withdrawal timing uses the authenticated `--withdraw-only`
response from the exact journaled Pod, retirement operation and process incarnation.
The receipt requires the withdrawal protocol and a confirmed withdrawing/draining
state. An intent, a different owner or a later `beginIssued` checkpoint cannot
establish or move that timestamp. Capacity checks between withdrawal and fencing
can legitimately take longer than the protected HTTP request; the HTTP cohort
proves continuity across actual withdrawal, while the separate pinned 315-second
background work, recording checks and normal routing/fence/drain barriers prove
safe owner removal. All original deadlines and readiness/capacity floors remain.
The failed December 4 staging observation remains failed and requires a fresh
qualification with this observer; its reports are not retroactively certified.

The supervisor's immediate POST response can still be `checking` while it verifies
both participants. That response establishes acceptance of the command, not
withdrawal. When qualification observes this boundary, it polls status for that
same operation/incarnation and confirms the original Pod UID until withdrawal is
acknowledged, within the existing HA observation timeout. It sends no second
withdrawal command. Failure, changed identity, a return to serving or late
completion still blocks evidence. The regression exercises the real supervisor's
asynchronous capability checks, rather than assuming a synchronous test response.
The local HTTP regression executes the exact serialized Pod probe against the
real four-slot admission implementation, proving one rejection followed by one
accepted run retaining its permit. Fast source checks also cover no-replay and
deadline behavior before image builds.
Deadline accounting is tested with a deterministic clock, and local HTTP tests
verify that stalled headers/bodies abort without replay. A compiler regression
checks that the serialized Pod function remains self-contained after bundling.
An idle pre-transition WebSocket starts a late action, then resumes the accepted
run through a new connection. Persisted acceptance/completion events must show
one run, one start and one completion. Existing published browser/OAuth, schedule,
accepted-work and continuous short-request probes remain mandatory.
HTTP/2 probes use an absolute deadline across headers and the full response body;
trickled bytes cannot extend it. Resets before headers and truncated bodies fail
settlement, and synchronous transport failures cannot orphan earlier requests.
The provider fixture uses the same HPA pause and temporary floor guards as the
production coordinator.
The provider browser check also exercises the actual served client: after
acceptance its connection closes, the client must automatically send one resume,
receive one completion, and never send another action start. A headless local
generated-client test independently checks the same behavior with a routed
WebSocket fixture. The provider-only case is deliberately skipped outside its
owned regional environment and cannot establish GKE evidence locally.

The temporary bridge and its provider children enter the existing durable staging
inventory before withdrawal. Their exact NEG identities become retiring before
deletion; they remain in cleanup verification after disappearing from live lists.
The independent expiry/settlement path still owns failed or expired runs.

Certificates compile from these validated observations **after both provider
phases and verified cleanup**, not from a supplied list of successful check names.
Version 2 of `runtimeControl.requestContinuity` binds the source, image set, chart digest,
predecessor manifest, normalized profile/hash and complete report hash. First
adoption records `bootstrap: passed`; a previously adopted installation records
`already-protected`. Exact-candidate recovery can use the first-adoption proof
after Helm has already installed its target values. Neither case authorizes a
different predecessor, silently disabling protection, or retuning its timing.
Explicit maintenance for incompatible schemas retains the adopted timing
configuration through its existing reviewed waiver/backup/cutover route. It does
not claim ordinary-update continuity or require an impossible backward-compatible
upgrade certificate. Maintenance cannot silently disable/retune this profile or
perform its first adoption. An uncertain Helm/schema acknowledgement still
retains the bridge for the existing inspected recovery path; network-write
reconciliation does not authorize replaying migrations.
Version 1 continuity observations cannot qualify this expanded suite. First
adoption requires 30 completed requests; an adopted predecessor requires 21.
The installed predecessor manifest digest binds its complete source, chart and
images, while the outer runtime certificate also binds the autoscaler policy.
The qualification command derives its read-only production preflight timeout
from the qualified profile (at least 20 minutes), including termination headroom.

## Verification and activation gates

Incoming proxy connections use a 620-second idle keepalive, exceeding the regional
load balancer's 600-second backend pooling timeout. A five-second minimum keeps
a recently used connection available to a queued POST while Nginx workers reload.
It is short enough to fit the existing shutdown allowance. These settings follow
[GCP backend keepalive guidance](https://docs.cloud.google.com/load-balancing/docs/https/request-distribution)
and [Nginx graceful keepalive support](https://nginx.org/en/docs/http/ngx_http_core_module.html#keepalive_min_timeout).
The Docker DNS/reload fixture uses the production client keepalive directives
and verifies that one POST after reload uses its original incoming TCP connection
and executes exactly once. Removing the minimum reproduced `ECONNRESET` locally.
Its owned-resource finalizer retains the request error together with any cleanup failure.

API and execution upstream groups explicitly use `keepalive 0` in production,
Compose and development proxies. Nginx 1.29.7+ enables upstream connection caching
by default. The API's withdrawal protocol closes idle connections while it still
accepts requests during routing propagation; reusing one of those connections
can race its closure and return a 502 for a workflow POST. The proxy therefore
opens a fresh internal TCP connection for each API/execution request. This also
protects retirement of existing API images with that withdrawal behavior.
The policy changes idle upstream reuse, not active response, SSE or WebSocket
lifetimes. It does not enable POST retries or relax the zero-failure traffic gate.
Shared DNS peer zones and background resolution remain required independently.
See [Nginx upstream keepalive](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#keepalive).

The fast proxy-image contract guards this explicit policy on PRs. The existing
local Docker proxy fixture also checks actual backend connection identities
through all three rendered templates using POST bodies and exact acceptance
counts. Socket identities do not depend on OS source-port allocation. Its existing
outage no-replay and browser checks remain required.

Image-CI retirement probes use a separate synthetic latest workflow with an
explicit file admission/release barrier. A 300 ms workflow can complete before
its pause reaches the owner, so elapsed delay alone cannot prove live controls.
The probe observes the admitted file, sends one scoped pause/resume to the owner,
verifies peer events, then releases that exact nonce. The same barrier is used
inside the optional bundle child; ordinary requests pass through immediately.
It has a bounded deadline and cannot retry controls, reuse an old marker or
change production debugger authorization. Recovery probes prepare the fixture
once per probe instance; failed/uncertain publication is never replayed.

Focused tests are enrolled in `verify-kubernetes.mjs`:

```powershell
node .yarn/releases/yarn-4.17.1.cjs exec node --test deploy/studio-server/scripts/request-continuity.test.mjs deploy/studio-server/scripts/proxy-continuity-transition.test.mjs deploy/studio-server/scripts/request-continuity-evidence.test.mjs deploy/studio-server/scripts/request-continuity-transport.test.mjs deploy/studio-server/scripts/ha-rolling-upgrade.test.mjs
```

They exercise rendering, inheritance/rejection, drain timing, first handoff,
HPA capacity fencing and restoration order, exact-token admission, lost acknowledgements,
UID replacement, cleanup, real HTTP/2 deadlines/resets/truncated bodies,
and certificate refusal for missing/short/duplicate/mismatched observations.
Run the complete Kubernetes verification command and the repository headless
Playwright runner before handoff. Docker/Linux checks establish process ownership
and packaged tooling behavior; they do not establish regional GKE continuity.
The Kubernetes runner bounds file concurrency to four, in addition to the CLI
journey suite's own bound, so local process contention cannot starve simulated
API requests past the existing lease/metrics freshness limits. The actor browser
registry check runs with workspace dependencies; the Linux kernel ownership
container remains dependency-free. The published web-app Playwright assertions
use the current Decision AI labels.

The backup-adapter timeout regression waits for its real child listener before
starting the timeout under test. Slow CI process startup cannot substitute for
the shutdown proof: the same supervised process group must stop, its exact port
must be reusable, and no child may write after recovery begins. Fixture readiness
has its own bounded wait and failed setup still supervises that process tree.

Plan-audit verification on 2026-10-30 passed:

- Full Kubernetes command: main suite 840 passed, three expected skips; initial
  contract lane, Linux ownership checks and all local/prod Helm renders passed.
- Final continuity, independence, admission, evidence and publication regression
  run: 104 passed, one platform-specific skip.
- Production-cutover lane: 242 passed, seven expected skips; executor-source
  checks passed three tests.
- Headless web-app checks: eight passed; the live provider browser case was
  skipped locally. Documentation links, CI policy and test-style checks passed.

Private logs are under `artifacts/continuity-implementation/`. These counts
overlap and must not be added together or represented as provider qualification.
The first broad audit run had one maintenance recovery CLI failure (838 passed,
one failed, three skipped). The exact case passed in isolation, and the full
rerun passed. The initial failure log is retained; its cause was not reproduced
and is not represented as a successful run.

Remaining essential acceptance work includes one successful isolated regional GKE
qualification, provider cleanup, qualified-manifest publication, fresh production
preflight and backup, and the first observed production transition.
Revalidate the exact source, installed predecessor, artifacts and scan freshness
before reusing an existing build or actor publication. The genuine later source
change requires its own build and qualification. Any provider failure remains a
failure and may require implementation changes before another reviewed run.
These repository changes do not automatically start a rollout or publication.

Operational preparation on 2026-10-31 completed candidate builds, scanned actor
publication and a local headless production-version continuity check. Its cloud
window closed with zero regional GKE qualifications and zero production serving
updates because the full remaining sequence no longer fit the fixed deadline.
Native preparation evidence was exported and independently verified before
temporary infrastructure/access cleanup and quota restoration. That was a closed
earlier window; its receipts do not settle the latest failed staging attempt.
