# Built-in resource monitoring

Available in Settings → CPU and RAM monitoring.

## Contract

Settings → CPU and RAM monitoring observes execution and editor/dashboard replicas without
changing resource reservations, replica counts or admission limits. Supported
launchers enable one API-owned sampler per container. Child executors do not
start another sampler. PostgreSQL stores seven days of minute buckets; MinIO,
external agents, Docker socket access and cloud credentials are not involved.

This read-only tab sits immediately after Deployment. It fetches history only
while selected and cancels its browser polling and pending request when the user
leaves it. It does not depend on loading deployment topology or concurrency
settings. Background collection continues when the tab or settings modal is closed.

Container counters come from the process's own cgroup v1/v2 membership and mount
mapping. Bare processes and containers without readable counters use explicitly
labelled process CPU/RSS. Never substitute host capacity for a reservation.
Container charged memory, estimated working set and process RSS remain separate
definitions. Kernel memory high-water values are lifetime observations, not
selected-period peaks. Restart/OOM counts remain unavailable without a platform
source; cgroup memory-limit events are not Kubernetes restart counts.

CPU is a cumulative-time delta over monotonic elapsed time. Counter resets and
long sampling gaps have no CPU estimate. Each process incarnation has a fresh
identity; old histories survive replacement. Minute buckets retain aligned
observations, duration-weighted sums and mergeable distributions. Period p95 is
derived from the merged distribution, never an average of percentiles. Pool
peaks use contemporaneous samples, never sums of individual historical maxima.
Pool totals describe reporting instances, not an authoritative Pod inventory.

### UI terminology

- A **monitoring session** is one monitored server-process lifetime, identified
  internally by its incarnation UUID. A process restart creates a new session
  even if its replica/Pod name is reused; earlier sessions remain in history.
- The summary counts sessions with samples within the freshness threshold and
  histories available across all views for the requested period. It does not claim current liveness or
  a complete replica/Pod inventory. Omitted sessions remain an explicit warning.
  The omitted-session warning, cross-view session summary and explanation appear below the charts,
  immediately above the session detail cards.
- **Execution replicas** and **Editor and dashboard replicas** identify the
  roles represented by totals. **Resource view** uses the shared segmented
  switcher with one button per role and measurement scope, normally these two
  choices. Container totals keep **Execution replicas** before **Editor and
  dashboard replicas**; process-only choices follow in the same role order. API
  ordering and period changes cannot reorder available choices. The switcher
  supports keyboard activation, indicates the selected button and
  wraps within narrow panels. Individual sessions and
  restarts do not add duplicate buttons; their detail cards appear
  below the selected role's charts and statistics. Container and process-only
  scopes remain separate; process-only choices explicitly say **Server process
  only (RSS)**. Combined servers belong to execution totals, matching the history
  query, and remain labelled as combined servers on their detail cards.
  The latest total identifies how many sessions contributed to that observation.
  Period choices (**1 hour**, **24 hours**, **7 days**) use the same segmented
  switcher. Its selected button shows the shared loading spinner while history
  is requested; role changes show it during deferred chart rendering. The visual
  spinner replaces the label only after 150 ms of continuous loading, avoiding
  flashes on fast updates. Completion or cancellation removes the pending
  animation, and a subsequent load starts a fresh delay. Accessible busy state
  updates immediately. Labels and button widths stay stable, and other choices
  remain available during loading.
  Retained controls, statistics and charts stay in place while requests are
  pending. The selected button provides loading feedback without inserting a
  temporary status paragraph above the content. Omitted-session warnings stay
  with session details rather than moving the resource controls when a response arrives.
  A retry retains the previous refresh error until a response succeeds, so starting
  another request does not briefly clear a known failure or collapse its message.
  Cancelled or failed requests cannot leave a spinner active or replace a newer
  selection. Background polling retains its existing interval and cancellation.
  If live session readings have arrived before historical totals are available,
  the group remains selectable with its detail cards and an explicit status;
  the UI does not invent aggregate statistics or chart values. A selection that
  disappears after a period change falls back to an available group.
- Missing requests/limits say **Not reported**, not **Not configured**. The
  telemetry schema cannot distinguish an unset allocation from missing metadata.
  Older observations say **No recent samples** while their history remains usable.
- **Container RAM usage** is cgroup charged memory, including child processes
  and filesystem cache. **Server process RAM (RSS)** is resident memory for the
  reporting process and excludes its children. **Container lifetime RAM peak**
  is explicitly separate from the selected period's highest observed sample.
- CPU help defines `1000m = 1 CPU core`. Approximate p95 is explained in terms
  of sampled time; its duration weighting and histogram approximation are unchanged.
- CPU and RAM tooltips show the hovered observation's local date and time along
  with its metric, using theme colors with readable contrast. Charts reuse the
  current view during a role switch so the control feedback can render before
  the new charts; unchanged charts are memoized rather than redrawn for loading
  indicators.

Presentation labels do not alter report identities, retention, statistics, API
field names or workflow execution behavior.

### Chart and navigation checks

In `deployment-status.spec.ts`, verify local timestamps and metric labels in
both tooltips. Reorder the response and check that resource choices stay in
canonical order. Keep the previous charts, error messages and control positions
stable while a request or retry is pending. Test the spinner just before and
after 150 ms, cancellation, desktop rail scrolling and narrow wrapped tabs.
Switching roles should reuse the current response without extra requests.

## Automatic startup and ownership

`container-server-config.mjs` enables both API roles for all six supported
dev/staging/prod × local/external-storage commands. Helm's `rivet.env.apiWorkload`
does the same for control and execution containers, including the single-machine
chart shape. There is no monitoring service, RBAC addition or operator credential.
The protected `RIVET_DEPLOYMENT_RESOURCE_MONITORING` JSON contains the internal
report URL, generic instance name and any known allocation. Vault dotenv loading
cannot replace it. Normal source-only API use without that installation metadata
does not opt into container accounting.

`resource-monitoring/runtime.ts` starts after ordinary storage/startup work and
reuses the managed PostgreSQL registry's existing pool on the control role.
The API process owns sampling; child executors and temporary overlap-maintenance
processes skip it. Drain/dispose stops its timers and aborts a pending HTTP report
without waiting for telemetry. A new API incarnation gets a new UUID even when
the Pod/container name is reused.

Linux discovery resolves `/proc/self/cgroup` against `/proc/self/mountinfo`.
Cgroup v1 uses `cpuacct.usage` and `memory.usage_in_bytes`; v2 uses `cpu.stat` and
`memory.current`. These cover the container's child executors. Missing optional
working-set/peak/quota counters remain unknown. Failure to find readable primary
counters at startup selects Node process CPU/RSS, explicitly excluding children.
Subsequent read failures leave gaps; they never mix a different scope into an
existing incarnation. Bare processes never guess a host cgroup.

Helm reads the actual container's requests through the downward API, with explicit
millicore/byte divisors. Limit references are emitted only for declared limits;
otherwise Kubernetes can substitute node capacity. Compose has no default
reservations. A readable kernel quota/limit may supply a limit, never a request.

## Reporting, history and bounds

- Sample on shared five-second wall-clock boundaries, with monotonic elapsed time
  for CPU. Missed ticks do not queue. At most one sample per five-second slot.
  Redundant ticks in the same slot leave the last accepted CPU baseline intact
  and do not count as dropped observations. Backward wall-clock movement and read
  failures still invalidate the baseline.
- Report approximately every 30 seconds with one request in flight, a five-second
  HTTP deadline and failure backoff capped at two minutes. Keep at most six minute
  buckets per collector; evictions increment a dropped-observation count.
- `POST /internal/resource-monitoring` checks existing executor authentication
  before reading its bounded 128-KiB JSON body. It validates the installation,
  identity, timestamps, finite values and unique sample slots, then projects only
  allowed telemetry fields. HTTP 202 acknowledges buffering, not durable storage.
- The control hub retains at most 128 reporting incarnations and writes at most
  32 per batch. New reports cannot starve another worker. One SQL statement updates
  each instance and its minute buckets atomically; revisions make replays safe.
  Minute histograms retain weighted sums and observed maxima, reducing repeated
  long-range work without averaging percentiles. Boundary minutes use clipped
  sample durations. Raw observations remain available for aligned pool peaks.
- Additive schema **21** creates `resource_monitoring_instances` and
  `resource_monitoring_minutes` through the ordinary migration owner. There is
  no request-time DDL. An old reader's execution data is unchanged.
- Cleanup removes at most 500 expired minute rows and 100 expired incarnation rows
  per minute. Reads exclude observations outside seven days immediately; physical
  deletion can catch up gradually after downtime. Cleanup failures are logged and
  retried on their own interval; they never back off successful metric writes.
- `GET /api/deployment-status/resources?period=1h|24h|7d` uses the existing operator
  authentication. Each control process caches/coalesces each period for 30 seconds,
  including failures. Browsers do not poll workers. Reads return at most 64 recent
  incarnation histories and 338 chart points per series. The omitted-history count
  is a lower bound because the same incarnation may be outside the database window
  and present in the live cache. Pool member counts belong to the same timestamp
  as the displayed observation; current reporting counts are shown separately.
  All telemetry SQL has a five-second statement deadline, a one-second lock
  deadline, and a six-second client deadline. Seven-day reads use sequential
  six-hour batches in one repeatable-read, read-only transaction, with an
  eight-second acceptance budget including connection acquisition, transaction
  settlement and result assembly. Each batch
  keeps the five-second statement cap and shortens it to the remaining total
  budget when necessary. The full-week workload fixture includes seven execution
  workers plus a control reporter, each spanning three process lifetimes. An unconfirmed rollback discards
  its connection rather than returning uncertain state to the shared pool.
  Transaction-local JIT/scratch settings avoid compilation and unnecessary spills;
  `work_mem` is 16 MiB per PostgreSQL operation, not a global database change.

Seven-day batches retain the same global time range and global 64-session
selection in one database snapshot. Bucket filtering only limits each batch's
working set; it does not clip sample weights at internal boundaries. Batch
boundaries align with whole chart bins. The reader concatenates and orders
those bins, combines histogram weights and weighted sums, retains the largest
observed peak, and only then calculates the period average and p95. It never
averages batch percentiles or adds independent peaks. Pool membership and
same-slot coverage checks remain unchanged. Membership scans use four small
columns and only lifetimes overlapping that batch, with inclusive start/end
bounds to preserve membership in adjacent boundary slots. The newest raw pool
sample is retained across batches. One-hour and 24-hour reads keep their
single-query path. An empty global session selection finishes after one batch.
If any batch fails or the overall budget expires, the whole read is discarded;
partial results cannot replace the last accepted history. Existing cached/live
fallbacks, per-period coalescing and the browser's ten-second timeout remain.
Failed refreshes log the period and a bounded error code once per shared read;
SQL text, connection strings and error messages are excluded. Cached responses
do not repeat that diagnostic. `57014` identifies a server statement timeout;
`RESOURCE_HISTORY_READ_TIMEOUT` identifies the overall read budget.

Charts separate container totals from process-only totals, and control from
execution pools. Chart averages use 1-minute / 5-minute / 30-minute bins for
1h / 24h / 7d; period statistics retain the individual observed peaks. Missing
chart intervals are null. A lone numeric chart point is drawn as a dot. Pool statistics require all
known participating incarnations in the same slot, sample timestamps within one
second, and normal 4.5–5.5 second intervals. Partial slots remain incomplete;
independent historical maxima are never summed. A reporting count is not a
desired/ready Pod count. More than 64 histories can require a narrower time range.

Pool chart bins average only complete raw slots. A bin's `complete: false` means
some slots were incomplete, not that its numeric averages are invalid. The UI
plots those valid averages and preserves null gaps when no complete slot exists.
The latest pool observation is a raw slot: its incomplete CPU/RAM totals remain
unavailable. Neither chart rendering nor same-slot timer handling relaxes the
membership, timestamp or interval checks on raw pool observations.

Current values include their last sample time; after 90 seconds they are stale.
The browser refreshes every 30 seconds and aborts a read after ten seconds;
displayed timestamps continue aging even when a response never arrives. Switching
periods or a failed refresh retains existing data while showing its actual age.
The first sample has no CPU rate yet. An initial memory gauge can still contribute an observed peak even
when its elapsed-time coverage is unknown. Active runs come from the admission
snapshot, not its cumulative accepted counter. Disabled admission does not track
active permits, so its active-run count is unavailable rather than zero. A run limit is shown only in
`enforce` mode; observation-only/disabled admission and control-only roles do not
claim an enforced limit. Captured kernel memory high-water values have cgroup lifetime scope.
They are separate from the selected period's highest observed sample.

## Failure isolation

Telemetry starts after normal startup and never participates in workflow
admission, readiness or the accepted-work shutdown deadline. Failure drops
bounded observations and leaves visible gaps; it never queues graph execution.
There is no telemetry database, disk or network operation in a workflow handler.
An unavailable database preserves cached/live observations with a warning. A
control crash can lose an acknowledged but not-yet-written telemetry batch; this
best-effort monitoring never replays a workflow or changes its outcome. Retained
database history survives application replacement.
Installation scope reuses the existing opaque deployment ID exactly,
including legacy punctuation and case. It is not interpreted as a path. The
shared validator bounds its length and rejects empty or NUL-containing values.

### Diagnosing unavailable history

An HTTP 200 can contain live data with unavailable history. Check the history
status and PostgreSQL logs for statement cancellation (`57014`) before
diagnosing a collection failure. Compare short and full-week reads. Inspect
batch range predicates, the session lifetime filter and temporary file usage.
A batch must read only overlapping sessions. Keep the per-statement cap and
the overall deadline in effect through result assembly.

Regression checks cover cross-batch histogram/peak/chart parity, a concurrent
write between batches, the global session/omission cap across all four views,
lifetimes starting or ending exactly at a batch boundary, overall deadline
exhaustion including a late confirmed commit, and connection discard after
failed rollback. Empty-history recovery verifies that the remaining batches are
skipped. A read that settles after its deadline is discarded without rolling back
an already confirmed read-only commit.
Use the full-week `--measure --workers=8` fixture with process restarts.
Verify more than six days of CPU and RAM coverage in both pools and all
25 retained sessions. Check retired-session lifetimes as well as timing and
response size. The browser fixture uses controlled responses. Verify reader
behavior with the PostgreSQL integration.

## Release preparation

When changing the schema version, run `yarn studio-server:verify:kubernetes` as
well as the migration checks. Its actual Helm renders assert that migration Jobs,
serving compatibility bounds and release manifests agree with the API version.

Render the installation's actual values before release. Telemetry reads each
container's admitted requests and declared limits. It leaves worker counts,
reservations and admission policy unchanged.

Include the installation's private recovery adapter in the normal release
readiness review: it must validate the actual installed schema and the candidate
checkpoint with the matching source-owned verifier. Schema-specific adapters may
need updating. Verify schema compatibility before [deployment](release.md).
Telemetry tables have no application-table foreign keys.

## Local validation and performance

Use the sampler and cache tests for blocked writes, cleanup, connection reuse,
omission counts and disabled or observe-only admission. Restart the generated
stack and check for one reporter per API container, old and new incarnation
histories, authenticated reads and unset reservations. Run the focused checks
from the repository root.

```sh
yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/resource-monitoring.test.ts src/tests/managed-workflow-schema-migrations.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api test:resource-monitoring-managed
yarn workspace @valerypopoff/rivet-studio-server-api exec tsx src/tests/resource-monitoring-managed.integration.ts --measure --workers=8
yarn node deploy/studio-server/scripts/verify-managed-workflow-schema.mjs
```

For UI checks set `PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0`, and use
`yarn studio-server:ui:observe deployment-status.spec.ts` with an isolated preview.

Performance acceptance budgets: collector below 10 millicores, bounded telemetry
buffers, small-run added p95 below 1 ms, and no repeatable throughput regression
above 3%. Large-payload and concurrent measurements must be reported separately,
with noise and cold starts visible. These are budgets, not zero-overhead claims.
For a controlled comparison, alternate monitoring on and off in the same
warmed process. Exclude diagnostic IPC from HTTP timing. Compare a 10 ms mock
provider with 32-byte and 64 KiB payloads at concurrency 1, 8 and 32. Bound
bursts to recording capacity and check that every recording persists before
the next phase. Measure telemetry outages separately. Keep collector allocation
and container RSS measurements distinct.

References: [cgroup v2](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html),
[cgroup v1 CPU accounting](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v1/cpuacct.html),
[cgroup v1 memory](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v1/memory.html),
[Node process counters](https://nodejs.org/api/process.html).
