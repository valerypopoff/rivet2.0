# Development

## Storage supported by every installation

Rivet Server serves from PostgreSQL and S3-compatible object storage only.
`studio-server:dev:local-storage` starts private PostgreSQL and MinIO; it does
not select SQLite or project files. See [offline migration](vm-to-managed-migration.md)
for the removal boundary and verification status.

The old upgrade prompt, SQLite activation/restart routes, local metadata
provisioner and filesystem runtime-library backend are retired. Missing managed
settings fail startup instead of importing local settings files or creating a
local database. Existing files/volumes are never deleted by this change.

Offline legacy-backup readers still understand old files and SQLite input.
They are import/recovery compatibility code, not a storage mode. Runtime-library
package caches, temporary downloads and the guarded predecessor-image rollback
projection remain local because they are not the authoritative server database.

## Workflow events verification

See [Workflow events](workflow-events.md) for the execution adapters,
bounded storage/query contracts and local qualification results. The feature
is disabled by default, including in the local stack. Enable it in Settings →
Workflow events → Event recording and Save. The managed setting is shared by
API roles; no environment edit or restart is needed. Days retained is saved in
the same Settings tab and controls leased cleanup. Valid query ranges remain
independent of that policy; deleted events do not reappear. Do not
edit private credentials to exercise the feature.

`yarn workspace @valerypopoff/rivet-studio-server-api test:workflow-events-managed`
owns a disposable PostgreSQL fixture. Add `--browser` to the underlying `tsx`
command when checking a built web preview; it runs the repository's headless
Playwright runner against real event data. The ordinary correctness run does
not need `--measure` or the longer `--query-study` qualification. Run this exact
managed suite locally when changing Workflow events queries, settings or their
integration fixture.

## Isolated latest-debugger verification

### Ownership and extension points

Managed latest channels reuse the Node debugger, one bounded HA stream and the
canonical per-project snapshot store. The ownership split is:

| Responsibility                                                                            | Owner                                                            |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Sockets, generations, reconnects and ordinary Node bridges                                | `executorSession`                                                |
| Verified handshake/channel facts, cursors, acknowledgements and selected-control dispatch | `ManagedLatestSession`                                           |
| Root lifecycle, follow/pin selection and serialized history                               | `LatestDebuggerRuns`                                             |
| Original receiver lifetimes and bundle membership                                         | Existing registry/coordinator and `useManagedLatestExecution`    |
| Canvas, prompts and Run Activity                                                          | Canonical snapshots/reducers through `remoteExecutionProjection` |
| Request-owned processors and private prompt callbacks                                     | Server `LatestDebuggerPolicy`                                    |
| Authenticated peer delivery, filtering and replay                                         | `LatestDebuggerRelay`                                            |

Core's `LatestDebuggerProtocol` defines the managed union and shared routing/control
readers/builders. Managed ingress is classified before legacy executor parsing;
typed lifecycle callbacks share the existing subscription and disposal without
pretending prompt closure/physical settlement are graph events. Producers retain
sentinels, authored payloads and the historical event-ID-first writer contract;
peer readers accept property reordering.

Add events through this contract with exact root/channel/owner provenance and
canonical reducers. Add controls with captured targets, never legacy node-ID or
processor broadcasts. Extend presentation roles in `ExecutorSessionState.connection`,
root lifecycle/control policy in the catalogue and `managedLatestControlState`,
and definition compatibility in `remoteExecutionProjection`. Do not add another
mutable ownership database, snapshot store or URL-based UI classification.

### Safety and regression contracts

Each genuine history loss invalidates pending-prompt proof, even after an earlier
warning. Toast deduplication is separate. An unavailable control owner alone is
not a history gap. The existing relay regression produces two actual ring
overruns; the two-browser prompt journey establishes fresh proof between two
losses while the other observer remains usable.

An owner advertising `promptLifecycle: 1` emits `latest-prompt-closed` before
consuming the exact callback. Retained questions are interactive only with valid
pending proof. Gap, closure, node/graph terminal and physical settlement handling
must not reopen an answered question. A throwing observer transport cannot
swallow an accepted answer or prevent registration cleanup.

HA acknowledgements require the original peer socket, forwarding ID, command ID
and validated result shape. Malformed/wrong-command replies leave the bounded
deadline to report outcome-unknown; no command is replayed. Timers are registered
before sending, disposed after failed sends/reset, and fenced against stale
generations. Replay also has a projection revision so nested selection or reset
retires the superseded reconstruction turn. Unsupported events invalidate only
their exact admitted root, not another root's prompt proof.

Original receiver authority is captured at root admission. Broader reconciliation
runs on ownership changes, not payload updates. The mounted ingress regression
uses eight retained roots and two open members: 100 payload-only snapshot writes
cause zero full admission checks, while 100 real source partial outputs still
perform exactly 100 targeted checks. Recording/local-run conflicts, tab renewal,
verified renames, membership retirement/rejoin and outside-group callers retain
their original lifetime fences.

The catalogue's phase, pause and abort facts drive controls independently of
evicted canvas history. Root outputs-ready, logical completion and physical
settlement are distinct; child readiness cannot change root status. The browser
history journey covers pause → root outputs-ready → resume, incomplete history,
and exact post-reconstruction controls. Selection releases superseded payload
references without rewriting authored graphs.

Production diagnostics use finite `ownership`, `broadcast`, `history` and
`unavailable` categories. Logs include only event/reason/cumulative count, sampled
at most once per reason per minute. Optional existing metrics expose
`rivet_latest_debugger_diagnostics_total{reason}`. No channel/run/prompt IDs,
answers, credentials or raw frames are logged. Throwing sinks are observational,
never execution authority. The unused strict debugger getter is removed;
optional accessors and generic adapters remain supported.

### Local verification and completion boundaries

Run the focused API gate in [routing](access-and-routing.md#channel-isolation-implementation-status),
App session/catalogue/mounted ingress and registry/selector suites, affected
Core/Node regressions, builds and App/API typechecks. The channel policy/HA tests
are enrolled in the default API manifest; five managed browser journeys are in
the weighted editor CI shards. Preserve enrollment when adding/renaming tests.

Start an isolated frontend on an unused port and use the required runner:

```powershell
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
$env:PLAYWRIGHT_BASE_URL = 'http://127.0.0.1:5197'
yarn studio-server:ui:observe managed-debugger-channels.spec.ts remote-bundle-observation.spec.ts ha-latest-replay.spec.ts run-cost-statistics.spec.ts --workers=1
```

Do not edit frontend source during acceptance: Vite HMR destroys sessions under
test. Do not restart the user's installation. Inspect screenshots/traces under
`artifacts/playwright/` on failure rather than weaken assertions.

The managed browser fixture owns real processors, policy/relay and independent
contexts, with synthetic hosted bootstrap/tree responses and ambient API rejection.
It checks different/shared channels, pinning, old terminals, prompts, repeated gaps,
reconnect, invalid handshakes and controls without replay. Legacy bundle and replay
journeys retain separate compatibility coverage. Real API/proxy fixtures exercise
routing/authentication independently; synthetic browser responses are not live
storage evidence.

The real storage/statistics journey executes a named-channel A → B → C bundle
while two admins observe, then adds a replay observer. Disposable PostgreSQL/MinIO
and deterministic providers assert one retained root, exactly four physical calls
(one LLM and three Decision AI), USD 0.009068 at explicit fixture prices, and
unchanged cost/request counts after replay. Published-version statistics remain
unchanged. The fixture is not evidence of live provider billing.

Actual forwarding is an explicit Docker integration, not a template-only check:

```powershell
$env:RIVET_DEBUGGER_PROXY_TEST_IMAGE = '<immutable sha256 ID of a cached proxy image>'
# Optional cached Node image ID/tag; default node:24-alpine, resolved locally.
$env:RIVET_DEBUGGER_PROXY_TEST_NODE_IMAGE = '<cached Node image ID>'
yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/latest-debugger-proxy.integration.ts
```

It never pulls images. New labelled upstream/proxy/network resources are verified
by exact IDs before cleanup. All three real templates forward the suffix and
query with a custom latest base; the obsolete fixed-path upstream variable is
absent. No paid calls, real workflow data, Kubernetes or GCP are required.

Local verification on 2026-10-29 passed 514 focused tests (202 App/session,
201 Core, 51 Node and 60 API/HA/metrics/proxy contracts), with no skips, plus all
22 headless journeys and actual forwarding through all three templates.
Core/Node/API/hosted builds, App typecheck, typed lint/format, architecture/import,
test-style, doc links and diff checks passed. Seven shard/enrollment and 15
CI-performance contracts passed. This is focused local evidence, not the entire
repository suite, native packaged-desktop acceptance or provider/production
qualification. Existing hosted dependency/chunk warnings remain. Disposable
fixtures were removed; the user's existing installation was unchanged.
Publication and deployment remain separate approvals.

Commit preparation repeated all 202 App/session tests, 60 API/HA/metrics/proxy
contracts, 22 browser journeys and three-template forwarding. It removed the
unused fixed-path NGINX variable, consolidated this guide's repeated review logs,
and cleaned duplicate/type-only imports and explicit Node test registrations in
touched API files. Assertions and lint rules are unchanged.

Use the API latest-workflow debugger tests to exercise retirement and mixed-version
protocol behavior. Run the backend restart browser scenario for recovery of unsaved edits.

### Explicit bundle changes

See [project bundles](project-bundles.md) for the managed container/duplication
contract (migration 16). Run `test:async-managed` for actual SQL/S3 copy, rollback,
membership, stale-preview and copied execution coverage. To check upload retries,
build the API and run `yarn node deploy/studio-server/scripts/verify-managed-workflow-schema.mjs`
with Docker available. It imports an exported bundle in disposable PostgreSQL,
replays the upload and recovers the original result using the submitted files.

Run the schema/remapping API tests, App registry/observation tests and the headless `explicit-bundles.spec.ts`
and `remote-bundle-observation.spec.ts` through the repository UI runner. No cloud
deployment or Kubernetes rehearsal is needed. The supported Node 24 toolchain is
required for release qualification; report local alternate-runtime evidence separately.

The bundle move/rename projection also has a fast web regression owner,
`tests/workflow-tree-ops.test.ts`, enrolled in the web package's normal `test`
command. It checks membership alongside paths before a background refresh.
`explicit-bundles.spec.ts` verifies a real drag/drop and project open while the
follow-up tree endpoint returns 503. Keep this failure case when changing tree
optimism or editor bundle bindings; a successful-refresh-only test hides stale
membership bugs. The bundle feature and modal/sidebar checks do not require a
Kubernetes deployment or a cloud rehearsal.

Streaming UI fixtures open their test-owned project through the mocked server
tree/load routes and the real dashboard/editor bridge. `streaming-nodes.spec.ts`
shares this setup across ordinary-node and cross-project streaming-port checks.
Persisted workspace recovery is also supported and tested separately: executor
and bundle observers must mount only after `RivetAppLoader` finishes storage
initialization, through its `wrapInitialized` boundary. Otherwise an early
`atomWithStorage` subscription can retain empty defaults despite valid recovered
data. `hosted-executor-origin.spec.ts` verifies seeded project tabs on first open
and reload, alongside executor origin and reconnection checks. The seeded-tab test
checks for React render-time updates from the executor registry and Emotion
selector warnings from the project-tab divider. That selector uses
`:first-of-type` for the sibling tab wrappers. The reload lifecycle suite covers
durable unsaved edits. Run these against a fixed production preview
when validating bootstrap changes, not a provider module changed mid-HMR session.
Isolated recordings fixtures provide an empty reference overview during dashboard
startup so the idle test can still reject unexpected API calls. The persisted
bundle-move test opens the reloaded folders using their current expanded state,
then checks the moved bundle inside its destination folder.

Isolated focus fixtures use `openHostedDashboardFixture` only before their scenario
starts. It permits one reload when a same-origin main-frame script request fails
with Chromium `ERR_NETWORK_CHANGED` or `ERR_CONNECTION_RESET` and the real frontend
bootstrap-error screen is visible. It never retries assertions, API failures,
missing modules or application exceptions, and removes its listener on every exit.
`waitForDashboardReady` fails promptly on that error screen instead of waiting the
full dashboard timeout. `hosted-dashboard-contracts.spec.ts` injects transient and
persistent transport failures, a missing module and an application exception to
keep the recovery bounded; `hosted-modal-focus.spec.ts` retains the actual focus
and cross-frame context-menu assertions. No serving retry behavior is changed.
For iframe-only browser-storage fault injection, select the child frame by
`window.top !== window`, not its query string: an init script can run while the
new iframe still has an `about:blank` URL. Keep the dashboard's storage available
and assert the actual editor recovery controls rather than an invisible frame.

The supported server development command is `yarn studio-server:dev:local-storage`
(Docker Compose with PostgreSQL/MinIO; Kubernetes is not required). Start with
[Supported Server Stack](./server-stack.md). Compose/bare-host material below is
retained for historical migration and isolated compatibility fixtures, not new
server deployments.

Only frontend source is watched by this container launcher. After changing API
code or its settings contracts, rerun `yarn studio-server:dev:local-storage` to
build and activate the current images while retaining PostgreSQL/MinIO data.
Restarting the existing API container alone still runs the old image. A newly
rebuilt frontend can otherwise expose controls that the older API cannot serve.

### Development frontend source-read failures

The Docker development web service compiles read-only host source mounts into
immutable generations. A Docker Desktop/host filesystem read failure can therefore
fail the frontend even when the source is valid. An observed example was
`[vite:load-fallback] EIO ... open /app/packages/evaluations/src/assertions.ts`.
The host and a subsequent read-only container probe returned identical SHA-256
content, and the normal production web build succeeded. Startup also reproduced
EIO across other source files while host compilation continued normally. This
establishes an unhealthy mount with intermittent individual read failures, not a
TypeScript or missing-source fix; it does not identify the exact underlying
Docker/Windows filesystem component. Bounded retries cannot repair a persistently
unhealthy mount or establish that the Docker launcher started successfully.

`dev/compile.mjs` classifies only EIO source reads in the watched application
source directories. Vite-wrapped `PLUGIN_ERROR`/`pluginCode: EIO` must identify a
load/open, or the syscall must be a read or source-metadata stat (also reproduced
through `vite:esbuild` while resolving a source-directory tsconfig).
Vite's CSS transform instead overwrites
`pluginCode` with CSS source; its confirmed wrapper must preserve Linux EIO
`errno: -5`, `plugin: vite:css`, `hook: transform` and an `open` syscall.
Output/cache writes, unclassified opens,
dependencies, syntax errors, missing files and permission failures do not acquire
this retry behavior. `dev/builder.mjs` retries the unchanged source twice, after
1s and 3s, using a fresh compiler **only after the failed child exits**. It never
publishes failed/partial output or retries an application's API/write request.
The previous good generation remains available; a first build remains unready
until a complete generation is published. A real source edit or successful build
resets the retry budget. Exhaustion leaves an actionable Docker file-sharing
diagnostic and waits for an edit/restart; it does not spin indefinitely.
The existing cache-busy five-minute policy is separate and unchanged.
When an edit supersedes an active compiler, the watcher logs the first changed
path/event so repeated supersession is distinguishable from an IO retry.

For a persistent EIO, check that the host file is readable, inspect the web
container logs and Docker Desktop file sharing, then rerun the local launcher.
Do not delete PostgreSQL/MinIO volumes, change credentials or modify the reported
source file merely to work around a mount failure. Restarting Docker Desktop can
interrupt unrelated local containers and requires explicit user approval; it is
not performed automatically by the launcher.
This policy is development-only; release build errors are not hidden or retried.
If Desktop itself fails to start (for example, its Secrets Engine cannot access
`engine.sock`), stop at that separate platform failure. Do not factory-reset
Docker, remove its credential storage or claim the Rivet stack is running.
Host-only build/browser results must be recorded separately from Docker startup.

Regression owners: `dev/build-failure.test.mjs` checks classification and budgets;
`dev/build-retry-process.test.mjs` runs actual watcher/compiler children with a
test-only Vite fault injector, checking transient recovery, persistent exhaustion,
syntax rejection, edit recovery, single publication and non-overlapping compiler
lifetimes. The regular web test command discovers both. Supervisor/generation
tests continue to cover source supersession and last-good-bundle ownership.
Local receipts are under `artifacts/local-web-build-*`; actual Docker/host source
read agreement is diagnostic evidence, not a deterministic reproduction of the
underlying Docker Desktop fault.

The six `dev|staging|prod` × `local-storage|external-storage` commands share
`container-server.mjs` and one normalized Compose model. Development builds source;
staging consumes immutable candidates; both production choices require promoted
release evidence and exact installation confirmation. The same managed API roles,
SQL/S3, schema tools and installation checks run in Docker and Kubernetes.
The development web source watcher does not update the compiled API image. If a
new UI field is absent from local API responses (for example, `savedProjects` in
the reference overview), refresh the local installation with
`yarn studio-server:dev`; a browser refresh alone cannot update that image. This
uses the existing launcher checks and preserves the PostgreSQL/MinIO data.
Explicit Kubernetes rehearsal/release commands retain their own reader guards.
After chart or launcher changes run `studio-server:verify:kubernetes`.

All six commands read `.env`. Tier prefixes are `RIVET_DEV_`, `RIVET_STAGING_`,
`RIVET_PROD_`; local stores never consume external credentials. Do not pass the
raw shared file as a serving container env_file, introduce a Kubernetes-only
serving guard, or add another migration/importer implementation. The existing
Kubernetes-specific environment projection remains confined to explicit rehearsals.

## Extending the shared editor after the ownership refactor

Hosted editor execution and Evaluation workspace behavior use the app-owned
modules, not wrapper aliases or a second runner. Start with
[App Architecture](../APP-ARCHITECTURE.md#execution-architecture),
[Evaluation workspace owners](../EVALUATIONS.md#workspace-source-owners) and the
[ownership/verification matrix](../EXECUTION-REFACTOR-ACCEPTANCE.md).
Use the existing provider contracts to supply hosted storage/runtime capabilities;
do not put database coordination into the extracted view components.

For editor changes, run the official `yarn test:app` runner and relevant builds,
then the required headless `studio-server:ui:observe` scenarios. Source-level
Node sidecar integration and a packaged Windows executor smoke are separate
checks; passing Browser tests alone does not verify desktop bundle execution.
Documentation-only reconciliations need documentation link checks, not a
Kubernetes rehearsal or a new browser run.

## Extending serving services

Normal server
composition now uses `src/hosted-execution/` for API-owned endpoint, web-app,
debugger, scheduled and Evaluation roots. The earlier prototypes under
`src/scripts/hosted-isolation/` are diagnostic tools, excluded from production
compiler inputs; they are not a fallback serving path. The already separate
editor executor and standalone Node/Desktop retain their existing execution.

The [hosted execution boundary](hosted-execution-isolation-candidate.md)
keeps graph work outside request-handling processes. Measure control and
published work independently when changing worker limits.

Keep graph execution and intermediate values in the child. Parent capabilities
own datasets, reference loading, runtime-library selection, accepted writes and
recording persistence. Bind each capability to its accepting run and request
context. The process owner must confirm tree exit and accepted-operation
settlement before releasing capacity; response delivery, cancellation and a
terminal database row do not prove physical completion. Failed roots and
uncertain writes are never automatically replayed.

Root and child captures share the existing byte/count budget. The bounded
capture-transfer turn limits temporary raw/serialized/IPC overlap; it does not
serialize graph execution. Preserve its begin/reserve/accept/end custody and
cancellation rules. A real 32-root test exposed missing recordings before this
coordination was added; checking only successful HTTP responses would miss that
regression. Qualification must read all expected recordings and measure kernel
peak memory, including process startup and replacement.

Linux builds require `cc` for the native descendant owner; Windows uses kernel
Job Objects. Bootstrap waits for OS ownership before importing the runtime.
The API image ships `tini`; Helm retains it explicitly, and Compose/restored-host
rehearsals request Docker init. Keep the backend supervisor's existing shutdown
order and exact old/new launcher checks during online editor adoption. These
mechanisms bound ordinary failure cleanup, not arbitrary malicious native code.

Use `hosted-isolation:candidate:verify`, `hosted-isolation:candidate:web-apps`
and `hosted-isolation:candidate:contracts` for current-driver checks. The candidate
benchmark runs API and load generation in separate processes and verifies
recording retention. Its opt-in `--profile` instrumentation is diagnostic only.
Run builds, heavy tests and benchmarks sequentially, and preserve unfavorable
results. The current tiny-endpoint medians added 0.34–0.94 ms; the stricter
1-ms tail screen failed for trivial Code and must not be reported as passed.
Local measurements do not establish hosted CI timing or production behavior.

Fast worker/service/custody tests are selected by the ordinary API manifest.
Real source and compiled process checks cover cancellation, replacement and
cleanup; the packaged Linux checks additionally verify init and detached-child
parent loss. Keep the Node handler/gateway suites as the transport coverage owner.
`workflow-async-managed.integration.ts` checks real PostgreSQL lease expiry while
non-cooperative Code retains the only execution permit, uncertain acknowledgements,
and terminal recording persistence.
`web-app-physical-ownership.spec.ts` checks prompt browser cancellation, rejection of premature
replacement work and successful admission after physical settlement using a
real local gateway. It is included in the standard editor CI selection; its
five-second allocation is a local estimate, not a hosted timing claim.

Runtime-library preparation returns a verified physical snapshot. API and editor
root runs retain that binding through later nodes, Subgraphs and background work;
activating a new release never clears another run's modules or removes its files.
See [Runtime Libraries](./runtime-libraries.md#on-disk-layout-and-execution-snapshots)
for cache recovery, retention and the first-upgrade precautions. The shared
bootstrap helper is packaged with both consumers; its local descriptor is not a
portable project or archive setting.

Open cross-client error handling questions are tracked in the [backlog](backlog.md).

Classifier providers are Core-owned and shared by desktop and hosted execution.
Their curated `modelOptions` also drive the shared Decision AI Model dropdown in
run/Profile inspectors: known model IDs and Custom model text entry. An absent
or blank saved model shows the provider default as selected, with no duplicate
Default entry or write during rendering. Selecting a model saves its exact ID.
The Token pricing aggregate-usage notice follows the selected catalog model's
`aggregateTokenUsageOnly` metadata. It is hidden for OpenAI, unverified custom
names and Model-input selections; inline and Profile editors use the same rule.
This UI metadata describes the upstream model contract. OpenAI's native cache
counts feed the shared Core cost calculator for inline/Profile outputs and
attempt receipts, including failed paid responses. Default and authored cache
prices apply before run-ledger aggregation; no hosted adapter or storage schema
change is needed. The pricing panel previews automatic long-context cache rates
and copies known cache rates with Use default rates. See the
[cache accounting contract](../CLASSIFIER-NODES.md#inline-and-profile-token-pricing).
Provider changes remount the model fields to discard transient Custom editing
intent. Returning to a provider derives the selection from saved data, so a
cleared custom name shows the default and an authored custom name stays editable.
Known parameter counts appear in model labels (for example `Joey-1 (2b)`),
including the automatically selected default. A size already encoded in a known
model ID appears once in the display label (`pplx-decider-v1.1 (27b)`). Unknown
sizes stay unlabeled; saved IDs and executor requests do not contain display suffixes.
There is no hosted override or network catalog fetch. Keep saved custom names and
Model-input connections intact; see the [model-selection contract](../CLASSIFIER-NODES.md#model-selection-ui).
Microsoft Decision-1 uses the `openrouter` provider and the native OpenRouter
Decisions API, default model `microsoft/microsoft-decision-1`. Follow the
[OpenRouter classifier contract](../CLASSIFIER-NODES.md#microsoft-decision-1-through-openrouter)
for credential precedence, evidence preservation and conservative pricing.
Configure `OPENROUTER_API_KEY` on the execution host (or its saved Classifier
settings), not as a browser-exposed environment variable. No Azure resource URL
or deployment is needed. Existing runtime settings injection applies to
endpoints, web apps, Evaluations and editor Node runs without another adapter.

The Liquid AI provider (`liquid`) supports `d1` (retained default), `d1.1` and
`d1.3-ultra`. Configure `LIQUID_API_KEY` on the execution host or save the key
in Decision AI settings. The hosted test in `jev-nodes.spec.ts` checks Ultra
selection and Profile extraction. See the [Liquid contract and local HTTP check](../CLASSIFIER-NODES.md#liquid-d13-ultra)
for image limits, Bounding Box response handling and pricing.

Perplexity uses the same registry/runtime injection with provider `perplexity`,
default model `pplx-decider-v1.1-27b` and host credential `PERPLEXITY_API_KEY`
(or saved Classifier settings / programmatic `perplexityApiKey`). Its native
Decisions endpoint is not Sonar or chat completions. Follow the
[Perplexity classifier contract](../CLASSIFIER-NODES.md#perplexity-decisions)
for inline image parts, smaller question limits and conservative cost accounting.
Do not expose its environment key to the browser; Browser execution is rejected.

Baseten uses the same registry with provider `baseten`, executor credential
`BASETEN_API_KEY` / programmatic `basetenApiKey`, and saved **Baseten API Key**.
Elephant-1 (9b) is the default; select Mammoth-1 (27b) or Joey-1 (2b) in the
shared Model dropdown. Joey-1 uses `decision-models/baseten-joey-2b-latest`
through the existing adapter and shared-State image path. The
stored value remains its full Model API slug, not the friendly display label.
See the [Baseten contract and local HTTP checks](../CLASSIFIER-NODES.md#baseten-elephant-1-and-mammoth-1).
There is no separate hosted adapter, browser-exposed key or GCP resource.

Provider hardening belongs in Core's shared classifier preparation/HTTP runner,
not duplicated host adapters. Graph and direct API State roots use the same
text/object/array contract; malformed shared input cannot become a fallback
candidate. HTTP 402/413 must not consume retry budgets or suspend profiles:
an unchanged request cannot fix credit or payload-size rejection. Keep ordinary
HTTP catch/fallback behavior, body disposal and cancellation intact. Run the
classifier boundary, registry-driven input-snapshot and aggregate-pricing tests,
then the hosted `jev-nodes.spec.ts` observer when changing these integrations.

The provider credential tests activate **Decision AI** with Enter because
the settings sidebar moves during the opening transition. Check the selected
page via `aria-current` and wait for the old modal to unmount before reopening
it. This ensures the saved key assertion reads a fresh input. Run the four
provider cases with `yarn studio-server:ui:observe jev-nodes.spec.ts --grep
"selection and extraction" --retries=0`.

### Workflow storage and execution

- Choose the [repository that owns the behavior](./architecture.md#workflow-repositories-and-serving-composition).
  Define its contract in `routes/workflows/data-backend.ts` and implement it in
  the corresponding `managed/` service. Use the domain entry point for shared
  request policy. A simple read can call the repository directly. Adding an
  operation to an existing service needs no forwarding method on
  `ManagedWorkflowBackend`. Keep the serving interfaces independent of the
  concrete factories so that maintenance methods stay private. Use public
  shared-package imports in new modules.
- Use `getWorkflowRecordingReader()` for the workflow catalog, statistics,
  summaries and replay artifacts. Use `listWorkflowRecordingRunsPage()` for
  history so filters are captured before storage acquisition. In serving code,
  keep writes in `persistWorkflowExecutionRecording()` for dataset retention
  and memory admission. Use `deleteWorkflowRecording()` so profile health
  reflects deleted evidence. These functions live in `recording-storage.ts`.
- Keep publication selection callback-based in `publication-storage.ts`.
  Snapshot the reviewed command and reject unknown kinds before acquisition.
  Put common validation in `publication-policy.ts` and recheck the reviewed
  project, draft and publication state inside the transaction. Endpoint access
  changes require an active endpoint even when historical versions remain.
- Construct serving resources in `storage-composition.ts` under one
  `WorkflowStorageServices` owner. Obtain health and Evaluation stores from
  that owner. Accepted recording tasks can use existing stores during drain.
  Prevent new construction and keep the owner attached if cleanup fails.
  Run `managed-operations.test.ts` and `workflow-storage-services.test.ts` for
  initialization failures, queued recording registration and shutdown ordering.
- Call `requireStructuralMutation` before acquiring storage for folder creation,
  project creation, copy, upload, Save As and bundle import. Pass an explicit
  save intent to `saveHostedProject`. Save As requires the reviewed mutation
  receipt. In-place saves use the existing project identity. Use the project repository's
  `createWorkflowFolderItem` or `createProject` for folders and individual projects.
  Send uploaded bundle files to `bundles.importFiles`. Keep direct catalog writes
  and prepared imports in trusted setup and migration code.
- Capture mutable request data before waiting for storage. Preserve the original
  cancellation signal when copying recording and reference queries.
  Keep web-app executable projects paired with their selected datasets and
  resolve the source path and app binding against the saved project.
- PostgreSQL and object storage own the serving workflow data. Keep file and
  SQLite readers on the offline import and recovery paths.
- Extend `hosted-runtime-policy.ts` when adding execution dependencies. Supply
  explicit loaders for hosted Evaluation execution as well as serving runs.
  Keep transport credentials and request-context filtering in their owning
  transport. Keep durable scheduler and trial acceptance outside processor setup.
- Use `ExecutionSession` for one processor run. Attach surface-specific listeners
  before running it, await its full terminal, and leave recording persistence to
  the caller. Prepared but unaccepted scheduled processors still need disposal.
  A response can reach the caller while background execution continues.
  Use the session's recorder for Evaluations. Failed preparation has no run
  to record.

### Verifying workflow storage changes

From the repository root, run focused tests with
`yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/<file>`.
Use the same workspace prefix for the integration commands below. They start
disposable services and require Docker.

| Changed behavior | Focused tests under `src/tests/` | Integration command |
| --- | --- | --- |
| Repository routing, initialization and shutdown | `workflow-storage-routing.test.ts`, `workflow-storage-services.test.ts`, `managed-operations.test.ts` | `test:storage-managed` |
| Incoming references, cancellation and recovery | `managed-reference-query.test.ts`, `workflow-storage-routing.test.ts`, `reference-inspector.test.ts` | `test:references-managed` |
| Structural changes and bundle imports | `structural-receipts.test.ts`, `managed-bundles.test.ts` | `test:async-managed` and the [schema check](#explicit-bundle-changes) |
| Publication policy, history and execution caches | `workflow-publication-policy.test.ts`, `managed-publication-history.test.ts`, `managed-execution-service.test.ts` | `test:endpoint-releases-managed` |
| Hosted execution and Evaluations | `hosted-runtime-policy.test.ts`, `hosted-evaluation-execution.test.ts` | `test:async-managed` |
| Scheduled execution | `scheduled-run-execution.test.ts`, `scheduled-runs.test.ts` | `test:scheduled-managed` |
| Recording persistence and retention | `recordings-store.test.ts`, `managed-recordings.test.ts`, `recording-durability.test.ts` | `test:recording-durability-managed` |
| Offline migration | `migrate-workflow-storage.test.ts`, `local-workflow-catalog.test.ts`, `filesystem-recordings-root.test.ts` | `test:migration-managed` |

Exercise shutdown both before construction and during initialization. Close
producer admission before waiting for initialization. All startup callers must
observe the same failure and a retry must wait for successful cleanup.
`drain()` joins producers and flushes persistence. `dispose()` waits for that
drain before releasing the managed context.

For reference lookups, check the deadline during initialization, pool handoff
and active SQL. A lost write or commit acknowledgement must discard the
connection without replaying the write. For migration tests, create temporary
roots with the historical settings and snapshot sidecars the reader needs.

Use `createWorkflowRecordingQueue` directly for admission, backpressure and
policy tests. Reserve `createWorkflowRecordingStore` for offline index,
retention and cleanup behavior. In `recordings-store.test.ts`, hold the first
write to distinguish queued work from an active writer and await the drain
before checking the final write order.

Run `yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/workflow-async-process.test.ts`
for HTTP delivery, replay and process shutdown. The file starts one disposable
PostgreSQL and MinIO pair on demand. Each API process gets a fresh database,
bucket and temporary root. Keep the process exit checks before releasing
storage. A disconnect before startup must work without starting either service.
For concurrent requests, finish one at a time in reverse order and associate
each new recording ID with the request just released. Verify replay output by
ID so a swapped result fails regardless of the order returned by storage.

`test:async-managed` runs `helpers/workflow-publication-contract.ts` against
PostgreSQL and MinIO. It covers project/draft/publication preconditions, atomic
route conflicts, access changes after draft edits, endpoint/web-app independence,
unpublished access rejection, retained history and compact-tree status agreement.
Extend the shared contract for policy changes. Test race conditions and
integrity checks specific to an adapter in that adapter's suite.

Run `test:async-managed` and `test:scheduled-managed` against their disposable
PostgreSQL/MinIO fixtures when changing managed lifecycle or shared execution.
For browser-visible execution/recording changes, use the required headless observe
runner with `workflow-async-recording.spec.ts`. The disposable API serves real
recordings and the hosted UI can run from a local preview.

Finish `yarn test:style` before starting runtime or browser suites. Its asset
checks rebuild the Core outputs that those fixtures import from `dist`.
Run throughput and latency measurements separately from builds and other tests
to avoid resource contention.

## Recordings architecture and extension points

Recording capture, replay availability and execution outcome have separate owners.
New shared evidence types use the declared Studio Server shared workspace package
through type-only imports. Runtime imports keep the API's compiled sibling layout:
the exact reviewed boundary-ledger entries cover path conversion, HTTP errors,
health-evidence notification and metrics. Do not replace those runtime paths with
source-only package paths or add a forwarding module solely to hide a dependency.

An unavailable replay does not make a successful execution fail, and recovering a
recording must never execute the graph again. Keep production bookkeeping in the
background; the accepted crash window and durable editor protocol are documented
in [Recording durability](./recording-durability.md).

| Responsibility                        | Owner                                                                                                                            | Extension rule                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture graph events                  | Core `ExecutionRecorder`, API `ExecutionSession`, and the endpoint/editor/web-app/schedule adapters                              | Reuse the session recorder. Keep storage I/O out of Core and avoid serializing replay payloads on the production response path.                                 |
| Admit and drain recording work        | `recording-storage.ts`, `recording-evidence-work.ts` and `storage-composition.ts`                                                 | Use the existing bounded queues and storage lifecycle. Drain accepted work before closing evidence heartbeats or stores.                                        |
| Persist and repair managed recordings | `managed/recordings.ts`, `managed/recording-evidence.ts` and the existing maintenance owner                                      | Keep one stable recording identity. Publish artifacts and evidence together; retry persistence, never execution.                                                |
| Retain managed recording history      | `managed/recording-retention.ts`; composed and registered by `managed/recordings.ts`                                             | Read current limits each pass. Keep lease fencing, recording deletion and outbox insertion in one transaction; preserve protected evidence and cache ownership. |
| Browse projects and run history       | `managed/recordings.ts` for the catalog; `managed/recording-history.ts` for history pagination                                   | Count playable recordings and unrepresented attempts once. Include projects with only pending/unavailable runs. Read metadata rather than replay blobs.         |
| Search captured inputs                | `recording-input-filter.ts` with its source, extractor worker and cache                                                          | Preserve bounded reads, cancellation and progressive results. Missing replay data is unsearchable, not evidence that an input field is absent.                  |
| Aggregate outcomes and costs          | `recording-statistics.ts` and `recording-statistics-sql.ts`                                                                      | Keep execution outcome and telemetry completeness independent of replay availability; exclude duplicate evidence.                                               |
| Present and operate history           | `useRunRecordingsModalState.ts`, `useRunRecordingsController.ts`, `recording-run-hierarchy.ts` and the table/selector components | Keep session lifetime, request effects, pure family grouping and presentation separate. Invalidate stale requests when the view changes.                        |

The project picker and its global totals use one managed catalog query. Filtering
projects before merging evidence would hide an unpublished project's first run;
counting again in a second overlay would add work and allow inconsistent snapshots.
Counts are labelled as runs because some entries have no playable recording yet.

Extend the owning seam and its behavioral tests instead of adding a parallel
recording writer or another interpretation of status. Large query/controller files
are worth watching, but splitting them by line count alone creates more boundaries
without reducing responsibility. Extract a helper when it owns a distinct rule or
removes duplicated behavior.

The retention factory only captures existing dependencies and returns a task;
it does not initialize storage, read settings or start maintenance. The recording
service retains registration, repeated initialization, the startup recovery gate
and its compatibility export for `selectManagedRecordingRowsForCleanup`. Recovery
becomes ready after the initial maintenance pass settles, including a logged task
failure. The backend still suppresses serving maintenance for offline modes.
Retention limits apply to stored per-recording byte columns, not physical bucket
size. The SQL batch limits selected/deleted rows, not the work of its window scans.

The final serial case in `recording-statistics-managed.integration.ts` invokes
`helpers/managed-recording-retention-contract.ts` on its disposable PostgreSQL
database. It covers individual and combined age/count/byte policies, byte-limit
equality and each artifact's contribution, count exclusions freeing byte quota,
endpoint identity, protected evidence, tied batch boundaries, disabled/live limits
and rollback/retry after real outbox insertion. Policy cases share one maintenance
owner; the final expiry/handoff case also creates a controlled successor. Dispose
both before closing the pool; no extra database or MinIO service is needed.
Service tests separately protect
startup/failure ordering, the default settings reader and cache invalidation.

`managed-maintenance.test.ts` uses one disposable unit fixture for deletion
transitions and observational metrics. Keep completion, live-reference blocking,
disabled-policy blocking, failed reference reads and failed storage calls as
separate cases. Assert claim owner/token on the resulting metadata update.
Blocked-intent reopening is checked in PostgreSQL, including retry/claim reset
and immediate readiness; query-text matching is not proof of that SQL behavior.
The blocked-metrics test uses a deferred result, releases it before disposal and
has a test-level failure timeout; it does not race an arbitrary one-second delay.
In `recording-durability.test.ts`, hold the Brotli workspace while project
compression fails. Check that persistence remains pending and memory returns
to baseline after the compressor settles. Run this in the API test process
so the test exercises the same source or compiled modules as the suite.

Outbox claims check the current maintenance holder, fencing token and expiry in
the claim statement. A short shared lease-row lock ends before reference checks
or object-store I/O. Long tasks cannot continue claiming work after their lease
expires or another owner takes over. Existing per-key claims still govern already
issued deletions; this does not cancel storage calls or replay workflows.

`recording-durability-managed.integration.ts` covers real PostgreSQL/MinIO recovery
and the catalog transitions from pending to unavailable to playable to deleted.
`run-recordings-modal.spec.ts` covers the corresponding browser controls. Keep
mocked UI checks and actual storage checks separate: neither substitutes for the
other or for production release qualification. Durable recording defaults on;
an installation can explicitly opt out.

Keep recording tests at the layer that owns the behavior. Duration-format edge
cases belong in App's `recordingPresentation.test.ts`; one browser case verifies
that history renders the saved duration. Mocked history tests answer continuation
requests immediately unless a case explicitly holds a response to test a race.
Use response gates and observed cancellation for those races, not a sleep long
enough to hope a request remains in flight. Catalog arrival, pending/completed
session reuse and stale-result rejection each have their own behavioral checks;
do not repeat browser startup just to collect timing samples.
When replacing a held search, explicitly stop it before applying another filter:
Apply is intentionally disabled during an active search. Register the cancellation
observer before the Stop action so the test cannot miss the event.

Real PostgreSQL/MinIO crash, uncertain-write, deletion and blocked-storage checks
remain in the normal managed lane. Extra repeated latency samples use
`recording-durability:measure` explicitly; correctness CI does not depend on noisy
stopwatch comparisons. Legacy replay and offline backup import remain supported;
their format and recovery checks must stay even when the managed path passes.

## Serving-path regression checks

Normal API startup prepares `hosted-execution/` after settings, storage and runtime
libraries, before readiness and durable-job producers. Authored graphs execute
in owned processes; transport, fresh access decisions, datasets and persistence
stay in the API. Control-side runs share four slots; excess interactive requests
receive a retryable busy response, while schedules/Evaluations keep their existing
queues. Published execution uses its configured limit and preserves accepted work
while a live limit change prewarms or retires workers. An unconfigured combined
development server shares its four control workers across both URL families.
An execution-only deployment uses its explicitly declared worker count even when
the separate HTTP admission gate is disabled. Do not infer that a disabled gate
means the Helm worker-count declaration is absent; the default local chart uses
that combination.

Linux source/build use requires `cc` for the small process owner; Windows uses
kernel Job Objects. The worker bootstrap establishes OS ownership before loading
runtime packages or the development compiler. Image startup retains the init
reaper. Do not remove either layer or release a slot on response delivery alone.
Cancellation closes business operations but retains the accepted recording's
bounded handoff until terminal settlement. No failed root is replayed automatically.
Replacement timers belong to individual pool slots. Removing an idle slot must
cancel its queued replacement, while an already accepted durable lease can still
need a replacement outside the new steady limit. Launching a worker supersedes
the slot's older timer; otherwise overlapping shrink/grow operations can leave an
untracked live process. The real-process candidate contracts cover both boundaries.
The shared Linux process reader handles both `ENOENT` and an `ESRCH` from an
in-progress `/proc` read when a process exits. Other errors still fail closed;
an absent leader never replaces the guardian's process-group settlement check.
See [isolation qualification](hosted-execution-isolation-candidate.md) for current
evidence and open release gates.

Catalog serving uses `worker: true`; direct adapters remain useful for stopped
migrations and verification. Await initialization and disposal. Only serializable
storage options enter the worker; host leases/callbacks stay in the parent.
Publication preparation and commit are separate commands with a compare-and-swap
guard, not an unlocked read followed by an unconditional update. Never retry an
unknown worker commit automatically.
Managed execution concurrency tests cover published/latest endpoint and web-app
loads. Concurrent callers still share one route/object load but must not share
mutable project, attached-data, dataset-provider, access-list or diagnostic state.
All four paths reject artifacts whose project identity differs from the route's
selected workflow, before returning executable state.
Publication regressions mutate a caller-owned precondition object during artifact
preparation and require a stale-draft conflict with no route/history writes.
Worker-close and worker-loss regressions delay termination acknowledgement to
verify that disposal and maintenance leases cannot finish early; queued writes
are never replayed after worker loss.
Termination-request failure tests cover both worker loss and normal close: a
rejected request must not settle jobs, close or drain until a separate `exit`
event confirms the owner is gone. Repeated shutdown errors remain contained, and
canceling a drain wait must leave operation counts intact.
Queue cancellation tests distinguish pre-dispatch cancellation from a dispatched
write, verify pending-read drain and canceled readiness, and prove generation
paths cannot be retargeted before lazy startup. A canceled idle wait leaves the
actual operation running. Close remains usable on a canceled signal view.
Normal and failed close replies retain drain accounting until worker termination;
an unused close must not start a worker. Mode-change tests exercise both direct
and worker adapters: failed initialization leaves the old write policy intact,
startup does not enter write leases before initialization, and late initialization
cannot revive a shutting-down owner. Recreate a serving worker backend after
shutdown; offline direct adapters still support an explicit completed-close reopen.

For a fixed, disposable component comparison, build the API and run
`yarn workspace @valerypopoff/rivet-studio-server-api serving-refactors:benchmark 40`.
It checks identical results before timing fresh parse versus detached cached
materialization, and direct versus worker compact catalog reads. It reports
p50/p95/max durations, CPU, sampled RSS, event-loop delay and separate worker
startup. It accepts only a bounded iteration count, never a deployment URL,
credentials or a storage path.

Focused API tests: `parsed-execution-cache.test.ts`, `catalog-worker.test.ts`,
`managed-schema-cutover.test.ts`, `release-maintenance.test.ts`, `metrics.test.ts`,
`local-workflow-catalog.test.ts`, `managed-execution-service.test.ts`,
`managed-execution-cache.test.ts`, `managed-execution-invalidation.test.ts`,
`managed-publication-history.test.ts`, `managed-workflow-schema-migrations.test.ts`,
`hosted-evaluation-coordinator.test.ts` and `evaluation-runs.test.ts`. The real
`test:async-managed` runner owns disposable PostgreSQL/S3 services and includes
compact-progress detail reconstruction, rename, interruption/manual retry,
cancellation and terminal retention/publication contracts.

For a fixed managed workload, build the API and run this command in isolation.

```text
yarn workspace @valerypopoff/rivet-studio-server-api serving-refactors:managed-workload 100
```

The fixture uses disposable PostgreSQL and MinIO containers. Run it with Docker.
The workload has 12
projects, 300 nodes each, three initial publications, 96 recordings, and six
concurrent operations (tree, recordings picker, open, execution definition,
readiness, save/publication). Results must remain correct throughout. Report
cold/warm distributions, p50/p95/p99 (p99 only with at least 100 samples), CPU,
sampled Node-process RSS and event-loop delay. Container resources and real HTTP
latency are measured separately. See [resource sizing](resource-sizing.md).
The component command also reports cold cache admission and oversized bypass,
not only warm hits. Retain raw artifacts rather than treating synthetic latency
as a production promise.

`studio-server:verify:kubernetes` covers local launchers, the chart, maintenance
rendering, storage configuration and the controller still bundled in the API
image. The old Kubernetes release CLI and its journals have been retired.
Use the [release guide](release.md) for the actual predecessor upgrade,
migration and execution check on disposable staging.

The asynchronous endpoint fixture correlates each completed request with its new
recording ID, rather than assuming it is first in timestamp order. It still
requires exactly one new recording and the expected success/failure outcome.
The integration fixture counts full scheduler-snapshot reads while the third trial
is blocked: only the three execution claims may load snapshots, not their progress
updates or the two preceding settlements. Progress reads must retain scheduler-row
before projection-row locking; only terminal finalization loads the immutable
snapshot. A two-expired-job fixture verifies lease recovery reuses per-run metadata
within its transaction and preserves both interruptions without automatic retry.
It also rejects generic checkpoint writes before the first worker claim and immediately after manual retry;
the internal projection marker is established atomically and is never client-owned.
Terminal cancellation is idempotent and uses the transaction's own connection,
not a nested pool read that can deadlock under pool saturation.
Generic managed deletion and coordinator deletion share one locked primitive.
Unit and real PostgreSQL regressions reject queued/running parents and active
children, preserving evidence even when no coordinator route is enabled. Real
integration checks protection before dispatch and during a blocked trial, then
checks that terminal/non-hosted deletion still works. Keep job -> scheduler ->
projection locking; an unlocked status check before delete is not sufficient.
It never targets a deployment URL. Browser regressions use headless `studio-server:ui:observe
evaluation-history-paging.spec.ts run-recordings-modal.spec.ts` against a fresh
local frontend build. These checks establish correctness, not a production VM
latency claim; measure identical workloads before/after deployment separately.
Linked-child deletion uses the card's Recording actions menu. Keep those
data-membership regressions on the supported menu path, without forced clicks;
menu tests cover keyboard navigation, dismissal, focus return and disabled
actions during mutation/playback.

Migration 15 leaves released migration SQL/checksums untouched. Its running header
representation is not backward-readable by schema-14 code. The release's minimum
rollback-compatible schema is therefore 15, despite additive DDL; never widen
the compatibility window to bypass that representation boundary. Stop older
managed API readers as well as Evaluation workers before enabling new compact
headers. The explicit `--maintenance-cutover` helper stops release-owned
controllers and waits for their pods to disappear; accepted work must be drained
and external controllers paused beforehand. Ordinary rolling deployment does not
perform this cutover. See
[serving-path ownership](./architecture.md#serving-path-refactors).

### Desktop bundle browser harness

Most hosted regressions should use a fixed production preview to avoid HMR
changing ownership during a test. `desktop-project-bundle.spec.ts` is an exception:
its test-owned desktop host imports `/@fs/` modules and Vite's source shims, so it
requires the web package's `dev` server, not `preview`. Use a separate loopback
port and set `PLAYWRIGHT_BASE_URL` to it. Let initial dependency optimization
settle before the qualification run; an optimization reload can split React
module identities in this custom host. Do not edit source while it runs.
Run observe suites sequentially: their report and trace directories are shared.

## Browser fixture API isolation

Mocked browser API catch-alls must use `url.pathname.startsWith('/api/')`, not
`**/api/**`: ordinary Vite serves source modules such as `core/src/api/streaming.ts`
under `/@fs/`, and a broad glob intercepts those modules too. The cross-project
Subgraph browser regression edits connected target inputs and outputs through the
real editor, saves the target, then verifies renamed labels, preserved wires,
clean caller state, tab switching and saved-file reopening.
Self-contained editor fixtures must also mock configuration and Evaluation-library
bootstrap using `mockHostedEditorBootstrap`; a mocked workflow tree alone can leave
the project row disabled before the test reaches its owning behavior. The graph-port
rename fixture uses that helper and does not depend on an ambient API session.
Match recording catalog mocks by pathname with optional query parameters. The
browser requests `includeEvidence=true`; an exact URL glob without that query
silently bypasses delayed/error responses and invalidates those regression tests.

## Shared dropdown styling

`packages/studio-server-web/dropdown-styles.css` is loaded in both the dashboard
and hosted editor. It removes Atlaskit's inset colored left-edge shadow from
dropdown options, including portalled menus. Hover/selected backgrounds, input
focus rings, menu shadows and keyboard selection remain unchanged. Keep this
override at the shared Studio Server boundary, not in individual select controls
or upstream standalone desktop styles.
The installed Atlaskit 16 uses `react-select-…-option-…` IDs and does not
consistently expose option/listbox roles; the shared selector covers those
option rows as well as semantic options.

Verify the dashboard and editor paths with headless
`yarn studio-server:ui:observe run-recordings-modal.spec.ts hosted-file-menu.spec.ts
--grep "Any is first|shared Studio Server modal dimensions"`.

## Hosted WebSocket origin ownership

Automatic Node executor and latest-debugger URLs follow the browser's current
host, port and scheme (`wss` on HTTPS, `ws` on HTTP). `/api/config` retains its
absolute request-derived URLs for compatibility, with `executorWsUrlIsOverride`
and `remoteDebuggerDefaultWsIsOverride` identifying saved overrides. Only an
explicit `false` allows the hosted runtime-config normalizer to rebase an
automatic URL onto the browser origin. Saved overrides and responses from older
servers without these fields retain the existing same-host HTTPS upgrade policy;
cross-host overrides are never silently rewritten. Empty debugger URLs remain
disabled.

This supports dev tunnels which rewrite `Host` to `localhost` or terminate TLS
before the Rivet proxy. Do not enable trusted incoming forwarded headers merely
to fix browser executor routing: those headers also affect authorization and
OAuth URL construction, and remain a separate deployment trust decision. The
browser normalization changes no API-side host/auth policy or websocket path.

Verify with `hosted-runtime-config.test.ts`, API `app-settings.test.ts`, and
headless `yarn studio-server:ui:observe hosted-executor-origin.spec.ts`.
The browser fixture serves the real frontend at isolated origins and observes
the upstream Node executor's actual websocket target. Its matrix covers direct
HTTP with a custom port, direct Kubernetes HTTPS, Kubernetes TLS termination with
an internal service host and a public HTTPS port, tunnel Host rewriting, explicit
separate executor overrides (including path/query), and older server responses.
It is enrolled in the production-bundle CI lane. API `api-profile.test.ts` verifies
that control-plane config still preserves internal workflow URLs and requires
authentication; Kubernetes/proxy contract tests and the read-only Helm
lint/template verification protect the deployment boundaries. These checks do
not deploy to a live cluster or replace full managed-release qualification.

## Shared modal sizing

`packages/studio-server-web/modal-sizing.css` owns ordinary Studio Server modal
dimensions, loaded by the dashboard stylesheet and the hosted editor stylesheet.
Actual modal dialogs (`role="dialog"`, `aria-modal="true"`) use 960px width/max-width
and 700px min-width; every dimension is capped to the owning viewport minus 32px
(16px side gutters). The cap takes precedence over the desktop minimum on small
screens, including the editor iframe's narrower viewport. Popovers, menus and
non-modal input-path suggestions are not affected. Height and content scrolling
remain each dialog's responsibility. Do not add separate dashboard width props
or page-specific width overrides; change the shared variables instead.
Project Settings bounds its shell to the viewport and keeps the title and
section navigation outside the content scroller. Its grid row can shrink, while
individual panels retain their natural height, so long incoming-reference lists
cannot clip the final actions. On narrow screens, navigation stays above the
content in its own height-capped region; short viewports can scroll that region
independently without moving the title or the active section.
The Project Settings case in `modal-sizing.spec.ts` uses 40 incoming references
and verifies fixed header/navigation geometry and fully visible final actions
on wide, narrow and short viewports, scrolling only the active content panel.
Project connections and Workflow events use content sizing in this same owner.
They keep the ordinary width as a minimum and grow within the same viewport
gutters. The map uses the diagram's preferred width. Workflow events uses the
minimum width required by the result table so wrapping form controls do not
stretch the dialog. The dialog and its Atlaskit positioner share these limits.
Oversized diagrams and tables scroll horizontally inside the modal.
`dashboard/WorkflowLibraryPanel.css` owns the shared dark dialog surface, zero
body padding and dimmed/blurred Atlaskit backdrop. Register each new dialog and
its `--body`/`--blanket` IDs there. Bundle dialogs, including Compare bundles,
reuse the height/scroll shell in `WorkflowProjectBundleModal.css` and the standard
header, corner close control and footer/button classes. Verify the actual dialog
and backdrop on desktop and narrow viewports; using `ModalDialog` alone does not
apply the Server theme to a newly introduced test ID.
Only the immediate Atlaskit positioner (identified by its direct dialog child's
`data-modal-stack` marker) uses the same dimensions and auto side margins;
changing only the dialog leaves the library's smaller mobile/desktop wrapper
constraints in effect and can move the dialog off-center.
Do not size arbitrary dialog parents: custom JSON/response-inspector modal
backdrops must still fill the viewport. Responsive Run Activity drawers retain
their own full-width drawer layout even when accessibility marks them modal.
Edge-resizable fullscreen output also remains owned by `FullScreenModal`:
the shared fixed-width and centering selectors exclude dialogs and positioners
containing its existing `.fullscreen-modal-resize-handle` elements. Do not override
their width, min/max width or left/right bounds with the 960px policy; doing so
allows the pointer handlers to update saved state while leaving the visible shell
stationary. The exemption follows the component's resize opt-in, not a node type
or a hard-coded test ID, and does not affect ordinary dialogs or desktop styling.
The fullscreen output header keeps its full-width sticky layout, but its empty
space must pass pointer input to the output beneath it. Only the pager and toolbar
groups claim pointer input. `fullscreen-output-search-paging.spec.ts` scrolls
Copy Full Value and a chunk pager under the header's empty area, checks actual
hit targets and uses ordinary clicks to verify copying and page navigation;
search and the toolbar remain interactive.
Hosted Settings and Project Settings navigation stacks above the content at
editor viewport widths of 700px or less. This lives in `hosted-editor.css`,
without changing standalone desktop styles or the shared outer dimensions.

Verify with headless `yarn studio-server:ui:observe modal-sizing.spec.ts bundle-project-connections.spec.ts
project-info-modal-sections.spec.ts hosted-file-menu.spec.ts scheduled-runs.spec.ts`.
The sizing helper measures actual width, min/max constraints, centering and viewport gutters
in the dialog's own document. Dashboard coverage includes stacked schedule dialogs
and narrow viewports; embedded Settings/Project Settings retain their behavioral
tests while checking the same contract and stacked narrow-screen settings layout.
The CSS integration fixture also checks full-screen custom backdrops, outside-click
dismissal and drawer exclusion. No Kubernetes rehearsal is needed.
`fullscreen-output-search-paging.spec.ts` additionally drags both output-modal
edges independently and checks retained bounds when switching from Text to Object
output. It also checks the existing 360px minimum when resizing the owning viewport
and full-width output below that minimum. `FullScreenModal` listens for viewport
resize only while open and resizable; it normalizes displayed bounds without
overwriting saved preferences, so widening the window restores the preferred size.
Resize gestures accept only the primary pointer's main button and retain its
pointer ID alongside the edge. Other pointers cannot move or settle that gesture.
The browser regression covers ignored right-button drags, foreign-pointer moves
and cancellation, lost capture, and closing/reopening during a drag, including
restoration of the document's cursor and text-selection styles.
It is enrolled in the same production-bundle CI browser lane.
The small dashboard sizing scenario is also in the production-bundle CI browser
lane, so the stylesheet must work without Vite development style injection.

## Hosted modal focus ownership

The hosted Vite build routes `react-focus-lock` through
`shims/hosted-focus-lock.tsx`. An editor iframe's modal must not reclaim focus
while its document is unfocused: the dashboard's inline rename and publication
inputs are outside that modal's jurisdiction. Two separate document-level
modal stacks cannot determine foreground ownership across the iframe boundary.
The adapter uses the library's `whiteList` callback to decline focus handling
outside the focused iframe document, preserving the caller's existing whitelist,
refs, named exports, and normal trapping within the active document. Top-level
dashboard dialogs and standalone desktop Rivet retain their existing behavior.
The adapter also gates close-time `returnFocus`: dismissing an unfocused editor
dialog must not restore focus into the iframe and cancel an active sidebar rename.
Preserve boolean, focus-options, and callback forms of that library prop.
Fullscreen output's deferred initial focus checks that the active element has
not changed and that an embedded document still owns focus before applying it.
Find routing in both the hosted bridge and output search is scoped to the focused
dialog; mounted background output must not claim Ctrl/Cmd+F from another dialog.
Canvas hotkeys also decline prevented/composing events and events owned by dialog
controls (including buttons), so graph undo and navigation cannot run behind a modal.
Do not disable modal trapping globally or replace rename's blur-to-cancel rule.
`shouldReturnFocus={false}` only affects closing a dialog, not its active trap.

Verify with headless `yarn studio-server:ui:observe hosted-modal-focus.spec.ts
fullscreen-output-search-paging.spec.ts`. The focus regression keeps full output
open while exercising project/folder rename and endpoint typing, then re-enters
the editor to check search and Tab containment. It also dismisses an unfocused
editor dialog during rename and checks Find, undo, and navigation ownership across
stacked dialogs, including controls that are not text inputs. Mocked API writes
prevent this check from renaming or publishing any real projects. No Kubernetes
rehearsal is needed. `tests/hosted-focus-lock.test.ts` covers standalone/document ownership and
preserving the caller's focus exceptions.
The App DOM tests in `fullscreenOutputKeyboardNavigation.dom.test.ts` use a
controlled animation-frame clock to cover focus changes before deferred autofocus.

## Scheduled runs regression checks

See [Scheduled runs](./scheduled-runs.md) for ownership, storage schema 14 and
restore safety. After changes, run `yarn build:runtime`, API `test:files` for
`scheduled-runs.test.ts`, `scheduled-run-execution.test.ts` and
`managed-workflow-schema-migrations.test.ts`, plus the affected operational
copy/first-start/recording suites. Run headless
`yarn studio-server:ui:observe scheduled-runs.spec.ts`; it drives the modal against
a disposable authenticated API process, PostgreSQL scheduler and cross-project
recording execution, including lost Create/Run/Retry responses, real server
restart persistence, stale edits, temporary list outages and cancelling a waiting
HTTP node. Unit checks also cover acknowledgement budgets/rollback and an outcome
write failure after successful execution. Use `PLAYWRIGHT_BASE_URL` for a frontend served
directly when the ambient authenticated proxy is unavailable. No Kubernetes
rehearsal is required for modal changes. Concurrency/clock correctness on managed
storage also needs the real PostgreSQL integration check described in the feature
document, rather than relying only on SQL mocks.
The real-API browser fixture navigates to `about:blank` to stop dashboard polling
and drains route handlers with `unrouteAll({ behavior: 'wait' })` before restarting
or disposing its API. Restart reinstalls the isolated routes and bootstrap mocks
before reopening the dashboard. A controlled summary-request gate exercises the
old-generation request race; do not mask it with request retries or ignored route
errors. Cleanup still closes both owned servers if browser-route draining fails.
The standard web suite also includes `scheduled-run-api.test.ts` for malformed
acknowledgements and overlapping retired-response races; the browser check verifies
that accepted-action reconnection warnings disappear when the list recovers.
`scheduled-runs.test.ts` retains fixtures for importing original SQLite schedule
history and request receipts. These are offline input formats, not live scheduler
options. Unknown versions and damaged source schemas must fail without DDL.
Do not delete a source database or weaken schema checks to make an import pass.

See [GitHub Actions performance](ci-performance.md) for measured branch-workflow
bottlenecks, bounded API/browser concurrency, shared desktop artifacts, and the
verification boundaries that must remain intact when optimizing CI.

Portable exports have a dedicated [project-bundle contract and verification guide](project-bundles.md).
That guide covers public ESM/CommonJS loader checks, legacy alias dataset ownership,
release coordination, and the opt-in bounded packaging capacity probe.
Changes to dependency collection must be verified through saved storage adapters,
the public Node loader and the browser download flow, not source-text assertions.

## Managed local first start

Use `yarn studio-server:dev` (the `local-storage` launcher mode). It starts
private PostgreSQL and MinIO services and provisions the same managed schema
and object-storage contracts used by external deployments. It does not create
SQLite metadata or import legacy files implicitly.

The server verifies configuration and schema before becoming ready. Missing
credentials, retired backend selections and unfinished storage operations
must fail closed. Keep the existing shutdown, recording drain, startup fencing
and authenticated runtime-configuration protocols intact.

Run headless `yarn studio-server:ui:observe storage-retirement.spec.ts` for the
Storage panel. It covers local and external connections, hidden credentials,
loading and failed reads. The old restore bookmark must open the dashboard
without sending a restore request. The layout suite owns tab and spacing checks.

Use the API workspace's `test:files src/tests/api-profile.test.ts` to check
that retired routes return 404 for authenticated callers before body parsing.
Run `test:storage-managed` for normal operation and `test:migration-managed`
for database ownership, concurrent migration exclusion and interrupted upgrades.

For an HA handover check, set `RIVET_HOUSEKEEPING_TEST_IMAGE` to a locally built
API image from the checkout and run
`yarn node deploy/studio-server/scripts/verify-housekeeping-managed.mjs`.
The fixture starts PostgreSQL, MinIO and two successive private workers. It
compares ZIP bytes across the handover and checks that the next worker reports
an abandoned export as interrupted. To exercise the same handover with two
linked projects, set the image to a cached digest and append
`--provider-fixture`. The Linux lock tests in
`yarn studio-server:verify:kubernetes` cover process fencing separately.

## Collapsible recording families

`recording-run-hierarchy.ts` groups the current recording results by exact
`executionIdentity.correlationId`. A unique non-Subgraph row is the primary;
children start folded and expand into individually virtualized rows. Their green
connector aligns with the primary cards' left edge; the cards retain only the
small gutter beside that line, without an additional family indent. Child card
titles start with the timestamp, without a `Sub-run` prefix.
Sub-runs default to oldest-to-newest by the shown `createdAt` timestamp, with
recording ID ascending as the deterministic tie-breaker. An expanded family with
more than one child offers **Chronological** and **Project name (A–Z)** controls
in a labeled **Sub-run sorting** row above the children, aligned with the child
cards. This header is its own measured virtual row, outside the parent card.
Its label sits beside the controls, without a connector line. The child connector
spans the gaps between virtual rows and ends at the final sub-run card.
The last child has a 32 px gap before the next primary/context row, while ordinary
rows and the trailing end of the list retain their 8 px gap. `recordingRowGap`
drives both virtual offsets and connector cutoff. A changed successor invalidates
the preceding offset even if that child is offscreen; its base card measurement
remains reusable. Spacing never changes grouping, sort order or page membership.
Alphabetical order uses the displayed recorded project name, ignoring case, then
uses the same chronological/ID tie-breakers. Each family's choice is independent,
survives collapsing or virtualizing its rows and resets with a replacement query.
Success, failure and suspicious status never influence either order. Sort the
combined family after all child pages arrive, not each newest-first API page
individually. The same rule applies to input-search and Related sub-runs groups;
the top-level family/page order remains unchanged (newest-first in normal browsing).
For new recordings, `createdAt` means logical run creation/start, captured before
execution and before completion/upload/queue delays. Hosted execution sessions
and Core Subgraph invocations capture it on entry; Browser/Node editor captures
keep the same wall-clock value through their eventual upload. Older producer
adapters can recover a start/graphStart occurrence timestamp from the in-memory
recorder, falling back to its first event or capture time if no start exists.
This does not assert causal ordering of simultaneous executions or precision
beyond the timestamp and recording-ID tie-breaker.

Persistence reuses the existing `createdAt`/`created_at` storage field, including
PostgreSQL's existing provided-timestamp insert path. There is no schema/version
migration, new column, S3 sidecar, payload rewrite or artifact read on listing.
IDs, storage keys and workflow catalog update timestamps retain their existing
persistence-time behavior. Imports/restores preserve their supplied timestamps;
existing records are not rewritten or backfilled and may retain save-time
timestamps. Older producers that omit the optional capture timestamp keep the
previous persistence-time fallback. Mixed old/new rows therefore remain readable,
but exact start ordering is available only where the start was captured.

Editor uploads carry the optional ISO timestamp in
`x-rivet-recording-created-at`, not a new JSON field: older API replicas ignore
the header while continuing to accept their unchanged strict request body.
New APIs validate/normalize it and pass it into persistence. New APIs also accept
old uploads with no header. An old API may still record save time until it is
upgraded; this is a compatible semantic fallback, not a guarantee of new timing
on old replicas. The header is authenticated caller-supplied display/retention
metadata, not an authorization or cross-host clock-synchronization mechanism.

All uses of the existing timestamp now naturally follow logical creation for
new records: list order, keyset pagination, statistics buckets and age/count/byte
retention selection. Retention algorithms and suspension holds are unchanged;
a long-running run can already be old when its recording is finally persisted.
Do not estimate old starts by subtracting duration from save time, fetch replay
artifacts to sort the list, or infer start time from persistence-generated IDs.
Do not group by project/graph name or infer immediate nesting from the root key.
Missing or ambiguous primaries get an explicit context group, never a synthetic
recording. Ordinary modal browsing requests `groupByRoot=true`: SQL selects one
metadata anchor per family before applying LIMIT/OFFSET. Thus 20 per page means
20 top-level entries even if one has 151 descendants. Children load separately
through the existing disclosure, in metadata pages of at most 100, and never
consume ordinary page slots. Status filtering selects eligible anchors; child-only
matches stay in an explicit Related sub-runs context group instead of becoming a
false primary. Missing/out-of-project primaries and ambiguous keys likewise keep
one context entry per execution key. Unlinked legacy rows stay independent.
The `familyContext` browse-only flag prevents a context anchor from attaching to
one visible member of an ambiguous primary key after pagination; it is not persisted.
Child loading also prefers that explicit context anchor over a lone visible primary;
otherwise a partial page could select the wrong child endpoint and hide descendants.
**Filter by input**
searches only primary/root recordings (non-`subgraph_project` rows, including legacy
rows without surface metadata). It never promotes a child-only match into a root.
Expanding a root fetches all linked child metadata through the authenticated
`GET /api/workflows/recordings/:recordingId/sub-runs` path, in pages of at most 100.
These children bypass both input and status predicates and do not inflate match
counts or search progress. List responses include a browse-only `hasSubRuns`
presence flag computed from retained metadata across projects, independent of
status/input filters.
Roots with no discoverable children have no disclosure button; loaded empty
families also lose the button. Unknown presence from older API replicas retains
lazy discovery for compatibility. Already loaded children remain accessible even
if a stale presence snapshot says false. The flag is not persisted, requires no
schema migration, and does not fetch replay artifacts or issue per-root HTTP calls.
The retired SQLite recording indexes remain only for offline legacy-format
compatibility. Live recording pages use PostgreSQL; internal point lookups,
migration and retention must not add full-history child-presence aggregation.
PostgreSQL materializes the bounded metadata page before projecting presence.
Its aggregation includes only keys from that page, but counts all retained
primaries/children for those keys across projects and statuses. This preserves
global ambiguity detection and avoids grouping unrelated recording history or
repeating a full-history scan for each visible root. The selected page and
presence share one SQL statement snapshot; keyset timestamps retain PostgreSQL
microseconds and outer ordering remains newest-first. No index/schema migration
or additional database/HTTP round trip is required. Without a correlation index,
PostgreSQL may still scan metadata to find matching keys; this is not a claim of
constant-time listing or a rewrite of the existing family-pagination query.
Loading/failed disclosure controls provide feedback and retry; complete families
are published only after all pages load. View replacement
aborts pending child reads and discards late replies. An absent or ambiguous primary
key cannot manufacture ancestry. Changing workflow/page/filter resets expansion;
appending root matches preserves expanded correlation keys. Context disclosures
use `context=all` in Any or for a caller's foreign-project anchor, and
`context=project` for an anchor owned by the selected project. The latter only
includes other projects' children if the anchor's project also owns a caller
under that key, matching the normal project browse scope. The ordinary root-owned endpoint still requires a unique retained
primary. Counts and page bounds come from the family query, not catalog row totals.
Catalog/status summary counters continue to describe retained recordings, including
children; deleting a child must not optimistically subtract a family page slot.

`recording-workflow-scope.ts` owns the common metadata-only SQL selection for all
three backends. Window ranking uses global primary-key cardinality before scope
and status eligibility, preserving ambiguity across pages/projects. This scans
metadata to compute exact family anchors; it does not read replay artifacts, add
a materialized index, or change recording compression/retention. Existing API
clients without `groupByRoot` retain individual-recording pagination. No schema
migration is needed. Input search remains root-only with its existing cursor contract.
Regression coverage includes 25 roots/151 descendants, 20/10-page limits, context
scope, ambiguity, blank keys, deletion and stale replies in the existing SQL,
SQLite backend, hierarchy and Run recordings browser suites. The existing
`test:statistics-managed` command also executes family queries on disposable PostgreSQL.
The managed deployment-contract CI lane runs this command, including actual
recording-service presence queries on the production migration schema. It checks
cross-project/failed children, legacy and ambiguous roots, deletion, input-search
continuations and a 50,000-row history with low `work_mem`. `EXPLAIN ANALYZE`
asserts that presence aggregation is bounded by visible-page keys, rather than
setting an arbitrary wall-clock performance threshold. Timings are diagnostic;
the test never uses GCP or a configured external database.

Each page must identify the requested primary/page, contain only linked Subgraph
rows, make unique-ID progress and retain a consistent total. Final unique-ID count
must equal that total; repeated, incomplete or changing pages fail without publishing
a partial family and can be retried. This is a consistency check, not a database
snapshot: recordings can change after loading. Child-load errors are primary-owned
and independent of root-search errors; retrying one cannot erase another failure.
The observer covers repeated pages, concurrent count changes, incomplete pages,
unrelated rows and a stopped root search followed by child retry.

`RunRecordingsModal.tsx` retains expansion while hidden for replay, but
explicit close resets it. Folding never invokes replay loading, and deletion remains per recording.

Virtual offsets are index-based, but measured heights are recording-row-owned.
`refreshRecordingRowMeasurements` compares rows by identity before pruning their
height cache: a moved, offscreen primary that gains a disclosure control must not
retain its old height. Unchanged moved rows keep their measurements.

Called-project recording status follows execution failure, not the truthiness of
an error message. Core retains the actual Error until finalizing a child; an empty
message still produces `failed` metadata and an error terminal in its replay.
The caller may handle that failure through the Subgraph error output and still
finish successfully. Successful Abort Graph remains successful; unsuccessful abort
rejects the child and records failure. These are covered in
`GraphProcessor.asyncBranches.test.ts`, together with nested correlation and
upload-before-caller-completion checks.
The headless `local-editor-recordings.spec.ts` also checks actual Browser
cross-project failures and error aborts: the child upload must contain a failed
replay while a caller using the error output uploads a successful parent with
the same correlation. Uploads are intercepted; no working project is modified.

The local-editor recording API bounds parent and child error summaries to
16,384 characters instead of rejecting an otherwise valid replay for a longer
diagnostic. This affects list metadata only: replay content remains unchanged,
non-string summaries are rejected, and the total upload-size limit still applies.
The `oversized diagnostic` HTTP regression checks both upload routes, stored
failure status, bounded summaries and preservation of the full replay diagnostic.
Pruned split-run replay tests assert Core's canonical scalar
`control-flow-excluded` sentinel for a wholly unused output port. Exclusion is not
an array value type, even when the successful sibling outputs are aggregated.

Live cross-project execution events carry `execution.projectScope`. The shared
Browser/Node dispatcher and inactive-project snapshot reducer retain them in
Run Activity but do not project their graph/node IDs into the caller's canvas,
output buffers or LLM round history. This matters when duplicated projects reuse
IDs. Interactive child prompts remain answerable; child node terminals remove
only the matching prompt without writing caller node data or resetting the
caller's selected output-history page. Standalone child
replay remains visible through Core's finite `replayRecordedAt` provenance.
`executionIdentity`, `remoteExecutorHelpers`, and `projectExecutionSnapshotEvents`
tests cover the active/inactive projection boundary and replay compatibility.

New recordings retain external Subgraph project/graph names in optional
`graphStart.subgraphTargets` metadata. The existing target-preparation walk
captures plain string values for the current graph, including effective prefab
instance IDs, after target resolution. Display capture invokes no title getters,
adds no target reads and does not change execution or its access checks.

The node body and **Recorded graph** settings field read a recording-owned index
keyed by source graph, node and exact target/version. It verifies the recorded
source project and execution scope, independently of the replay tab's rebound ID.
Conflicting entries cannot overwrite one another into apparent certainty. Live
project caches never supply recording labels; older, incomplete or unresolved
metadata retains the ID fallback and an explanatory tooltip. These labels do not
establish that a child ran or authorize navigation.

During restoration/activation, the current tab's registered path controls both
recording selection and display mode before the global last-loaded path catches up. This keeps replay
nodes from briefly starting live preview requests, and keeps live tabs out of a
previous replay's mode. A same-ID tab at a different path cannot retain the old
recording selection. Both selectors share the same path owner rather than
independently deciding which path is current.
Manual recording loads capture the owning tab's runtime binding before opening
the file picker. A late result cannot attach to a closed, reopened, replaced or
rebound tab; a verified same-document move keeps the binding and uses its new
path. One pending-load identity is shared by menu entry points, so an older
picker cannot overwrite a newer selection or undo an explicit unload. Completion
rechecks both the active execution guard and the owning tab's execution state,
including inactive tabs. I/O errors from retired owners are ignored; current
errors retain the previous recording and use the normal error notification.
The hosted native picker suppresses cancellation only while choosing a file.
Other picker errors, read/parse failures and callback failures reach the normal
error handler; an aborted read after selection is still reported. Cancelling
the picker or failing to import leaves the current recording intact.
Committed project-content replacement clears only that owner's loaded recording
and tab indicator, including same-ID/same-path replacements and standalone
sessions. Ordinary tab switching, rejected/cancelled replacement and verified
moves keep their existing recording ownership. Clearing happens at the existing
content commit point, rather than when replacement is merely requested.

Recording tests divide responsibility between Core (capture, field validation,
serialization and transport), App (exact label lookup and editor ownership), and
the hosted browser (visible playback and navigation). Reuse the real workspace
fixture for delayed file-picker cases. Assert both current error notifications
and suppression after replacement or a newer selection; checking console output
alone does not establish what the user sees. The browser replay loop must observe
a new completed Run Activity entry after every Play command, since unchanged
output and an enabled Play button can still describe the previous replay.
Core's recording test fixture supplies fresh maps and sets for each playback;
scenario-specific topology, identities and callbacks remain explicit. Run a
scoped TypeScript check when changing these tests: `tsx --test` executes them
without typechecking their fixtures.

Run `yarn workspace @valerypopoff/rivet-studio-server-web test` for hierarchy
invariants (duplicates, ambiguous/absent roots, exact keys, incremental search,
large families), and `yarn studio-server:ui:observe run-recordings-modal.spec.ts`
in headless mode for keyboard expand/collapse, connector alignment, child replay,
filters, page-split families and deletion/failed-refresh regression coverage.

## Recording duration display

Run and Subgraph cards show duration in the header's top-right corner. Successful
runs omit the default **Succeeded** pill; other status badges sit at the top left,
immediately before the timestamp in the same header line, rather than occupying
a separate row. On narrow cards, long timestamps
wrap beside the badge while duration stays at the top right. The shared browser
layout check covers this placement for primary runs and Subgraph cards.

The stored `suspicious` outcome is displayed as **No final result** in both the
recordings list and playback, with the explanation **The run ended without a
confirmed final result.** This covers an excluded final `output` and unsuccessful
early termination; it does not classify ordinary empty or `null` values, or an
absent `output` key, as failures. Missing terminal evidence without a saved outcome
continues to display **Outcome unavailable**. Stored statuses, filters, statistics
and recording compatibility are unchanged.
The playback-history browser fixtures use the shared sign-in helper before
waiting for the dashboard, so they run against both protected local stacks and CI.

A visible three-dot **Recording actions** button sits at the bottom right.
Its menu offers **Show diagnostic details** (or **Hide diagnostic details**)
followed by a separated red **Delete** action at the bottom.
The trigger is absolutely positioned and adds no row or vertical padding to the
card. Only the final content block reserves horizontal clearance; family controls
and revealed diagnostic fields stay clear of its hit area. Browser checks compare
card height with and without the trigger and check long wrapped content on narrow
cards, including expanded diagnostic fields.
It uses the existing Floating UI library for positioning and keyboard navigation;
the popup stays inside the dialog's focus boundary and outside the virtual list's
clipping. Escape and outside clicks dismiss the menu; position updates follow
scrolling, and disposing the row removes its popup. Virtual-list focus can adjust
scroll while opening a menu, so scroll itself must not dismiss this popup. Deletion
and playback locks disable its trigger and close any open menu. The actions keep
their existing request and deletion safeguards.

`RecordingRunsTable.tsx` formats recording durations to two decimal places in
milliseconds or seconds (including the seconds component of minute durations).
Rounded integer centiseconds carry values at minute boundaries correctly, without
converting a formatted string back to a number. Invalid, missing, negative or
non-finite timings display `Unavailable` rather than crashing the modal or
presenting a misleading zero.
This is presentation-only: stored `durationMs`, replay timings and statistics
retain their original precision. App's `recordingPresentation.test.ts` covers
fractional milliseconds, seconds, minute-boundary rounding and missing/invalid
values. The recordings-modal cases verify the saved duration, missing success
pills, desktop/narrow header placement, child-card layout and accessible menu
actions. Status filtering and stored status values are unchanged.

## Called-project recordings in the caller browse scope

The recordings modal requests `includeSubgraphRuns=true` for an individual
workflow. Its scope includes direct recordings plus `subgraph_project` recordings
sharing a nonempty correlation ID with a retained, non-Subgraph recording owned by
that workflow. This includes nested called projects, but does not treat an inbound
child recording as an anchor that pulls in the caller's other children. Each row
keeps the project name and endpoint/called graph visible. Its replay-owning project
path (without `.rivet-project`) is hidden until **Show diagnostic details** is
chosen from the card menu; there is no inline disclosure control. Subgraph rows
also show **Execution correlation ID** in the revealed region, with a **Copy**
button that copies the exact `executionIdentity.correlationId`. This is the shared
execution-family identifier, not the recording ID or immediate parent ID. Neither
the menu action nor Copy opens playback or changes subrun grouping. Clipboard
success/failure is announced inside the details; the ID remains selectable if
copying is denied. The clipboard helper is shared with Published endpoints and
apps, including the fallback for HTTP deployments. The temporary fallback field
stays within the active modal's focus boundary and is removed before restoring
the Copy button's focus. Any remains the deduplicated all-recordings scope.

`run-recordings-modal.spec.ts` checks initially hidden diagnostics, keyboard
menu activation, exact ID copying, denied clipboard recovery, HTTP fallback and
focus restoration. Family and sorting cases also exercise resized diagnostic
rows and narrow layouts. Clipboard substitutes are page-local so parallel tests do not
share the operating system clipboard; the Published-items browser case retains
its real clipboard check for the shared helper.

The PostgreSQL recording repository uses metadata for ordinary counts,
status filters and offset pages. Bounded
input search uses the common root-only predicate and root-only `scopeCounts`, for
both Any and an individual workflow. Child discovery queries only metadata tied
to a retained primary ID, never child input artifacts. Deleting a discovered child
removes it without changing root matches/progress; deleting a matched root retires
its discovered children and rescans roots after a successful catalog refresh.
Search deduplication is owned by
the individual search effect's local Set, not a second mutable ref shared across
replacement searches.
Keyset continuations are bound to the include-child flag and reject non-boolean
flag payloads, preventing a malformed or direct-only
continuation from silently selecting an expanded scope. The fingerprint includes
the root-only search policy so pre-change child-inclusive cursors fail explicitly.
The backend option defaults to false to preserve migration verification and
existing direct-project consumers. Statistics and retention ownership are unchanged.
After a confirmed delete, the current view removes that row immediately. A later
catalog/scope refresh failure reports that deletion succeeded but refresh failed;
it must not restore the deleted row or imply the mutation can safely be repeated.
The same acknowledgement subtracts that row from known page/scope counts, its
owning project's catalog counts and Any totals, including its failed/suspicious
status. Counts never go below zero; successful refresh replaces these local
adjustments with server counts. Failed DELETE requests do not adjust counts.
Cached counts for a different workflow are invalidated rather than guessed.
Deleting a non-Subgraph root with a shared correlation key can also remove its
retained children from the caller browse scope. Both ordinary pages and filtered
matches retire that obsolete scope immediately, even if the following catalog
refresh fails. An active input search restarts through the existing guarded search
effect after the catalog refresh succeeds.
Deleting a discovered child does not rescan roots. A filtered root deletion
restarts the guarded root scanner, including in Any; ordinary Any deletion reloads
only its current page. Roots without a correlation key cannot anchor related
children. Workflow-selector counts explicitly say `in this project`: they describe
recording ownership, whereas selecting a workflow expands the table to related
children. Any's count remains the unique all-recordings total.

Historical recordings without correlation metadata cannot be linked reliably.
If their root recording has been deleted, child replays remain available under
Any or their own project, but are no longer discoverable through that root's
project scope. Listing never infers relationships from names, timestamps or paths.

Regression coverage: `recording-workflow-scope.test.ts`,
`workflow-storage-routing.test.ts`, `local-workflow-catalog.test.ts`, and
`managed-recordings.test.ts`. Run the complete headless modal observer with
`yarn studio-server:ui:observe run-recordings-modal.spec.ts` for durations,
expanded scopes, bad/input filtering, source labels, parent/child deletion,
post-delete refresh failures and request races. Set `PLAYWRIGHT_HEADLESS=1` and
`PLAYWRIGHT_SLOW_MO=0`; set `PLAYWRIGHT_BASE_URL` when not using the default URL.
For the root-only predicate and child discovery, exercise the scope tests and
then the PostgreSQL integration suite with Docker available.

```sh
yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/recording-workflow-scope.test.ts src/tests/managed-recordings.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api test:statistics-managed
```

## Recording input-path history

Run recordings remembers trimmed input JSON paths when Apply accepts the filter.
The history is browser-local (`rivet.run-recordings.input-path-history.v1` in
localStorage), shared across workflow scopes and browser tabs on the same origin,
and retained across modal close and page reload. Only paths are remembered, not
filter values or recording payloads; history is not stored in server settings.
Exact, case-sensitive paths are deduplicated and ordered most recently
used first. Focusing or clicking the path field opens the saved-path dropdown;
Arrow Down enters it, Tab navigates its selection/delete buttons, and Escape
returns to the field without closing the recording modal. Selecting a path edits
only the draft; deleting one affects only history, not the draft or active search.
Paths rejected by Apply's client-side validation are not remembered. Unavailable
browser storage falls back to in-memory history without preventing searches or
showing recovery warnings.
Uncommitted history changes remain authoritative in memory after a failed write,
so refocusing cannot forget a new path or resurrect a deleted one from stale
storage. The helper retains this fallback for the browser document, including
modal close/reopen. Pending per-path add/delete actions are retried against the
latest readable list, rather than overwriting it with an old whole-list snapshot.
This preserves unrelated additions and deletions made in another browser tab.
Shared history is still a best-effort browser preference, not transactional
multi-writer project storage. The dropdown itself can take focus so clicking its
padding or scrolling a long list does not dismiss it.
It cannot preserve failed writes across a page reload while storage is unavailable.
Cleared storage is treated as an empty history, not as an inaccessible backend.

The Web workspace test `recording-input-path-history.test.ts` covers normalization
and unavailable storage, including pending-edit rebasing. Run
`yarn studio-server:ui:observe run-recordings-modal.spec.ts --grep "input path"`
headlessly for deduplication, workflow switching, selection, deletion, keyboard
behavior, long-list scrolling, shared-origin tabs and reload persistence.

## HTTP Call settings regression

HTTP Call keeps retry, fail-on-status and catch controls in the final shared
collapsible **Error behavior** group. Its nested retry toggle still owns Repeat
times and Cooldown; Binary Output remains outside the group. This is layout-only:
serialized keys, output ports and runtime handling are unchanged. The Core
`HttpCallNode.editors.test.ts` checks the hierarchy, and the headless observer
`http-call-failure-headers.spec.ts` checks folding, retained values after retry is
disabled/re-enabled, independent fail/catch controls, control/body wiring and
terminal retry-response evidence. Core also checks that constructing the grouped
editors does not mutate authored data or change the node's port definitions.

Run all `test/model/nodes/HttpCallNode.*.test.ts` files in the Core workspace,
then `yarn studio-server:ui:observe http-call-failure-headers.spec.ts` with
`PLAYWRIGHT_HEADLESS=1` and `PLAYWRIGHT_SLOW_MO=0` against the current frontend.

## Tunnel-friendly development

The two development storage profiles use a watched bundle and guarded browser
refresh. See [development watch ownership](server-stack.md#development-watch-ownership)
for source mounts, startup budgets and changes requiring recreation.

The API, executor and web dependency stages install the checked-in Yarn release
as `/usr/local/lib/rivet-yarn.cjs` and bind both `yarn` and `yarnpkg` to it before
configuration or installation. Direct commands and nested build scripts therefore
use the repository pin without a Corepack download. Copying `.yarnrc.yml` with
`yarnPath` alone is insufficient: Corepack resolves `packageManager` before Yarn
reads that file. Ordinary dependency downloads still use the configured network
and caches. Corepack remains available for the separately configured pnpm tool.

When forwarding a development port, expose only the proxy. Keep internal service
ports private. Verify dashboard and editor authentication, WebSocket reconnection
and unsaved edits after a refresh. See [the editor bridge](editor-bridge.md).

## Offline migration verification

SQLite and legacy-file formats are accepted only as offline migration sources.
Use `sqlite-migration-source.test.ts`, `local-source-budget.test.ts`,
`local-browser-backup.test.ts` and `test:migration-managed` for source integrity,
bounded copying, ownership checks and target fencing. See the
[offline procedure](vm-to-managed-migration.md).

## Model-node failure controls

LLM Chat and Classifier Evaluate share the node-owned error boundary documented
in [editor-bridge.md](./editor-bridge.md#model-node-error-behavior). The default
still throws failures. Explicit Catch all exceptions returns scalar Run failed /
Run error ports and excludes ordinary answer outputs. Disabling status throwing
handles only typed non-2XX failures. Keep explicit graph cancellation uncaught,
preserve retry and profile-fallback ordering, and do not cache caught failures or publish them
through the display-only terminal nodeError channel.

Focused verification:

```sh
yarn workspace @valerypopoff/rivet2-core exec tsx --test --test-concurrency=4 test/model/nodes/RunFailureNodes.test.ts test/model/nodes/LLMChatV2Node.test.ts test/model/chat-v2/*.test.ts test/model/classifier/*.test.ts test/model/nodes/HttpCallNode.*.test.ts test/model/SplitRunProcessor.test.ts test/model/GraphProcessor*.test.ts
PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe model-error-behavior.spec.ts jev-nodes.spec.ts --grep 'Error behavior switches|Classifier cards|legacy Jev'
```

The browser regression signs in through `authenticateIfNeeded` when the local UI
gate is enabled; `RIVET_KEY` must be available to the runner. It checks both Error
behavior toggles, dynamic ports, body summaries, exact saved fields and reload,
plus the adjacent Classifier card and legacy-Jev editor regressions. Expand
collapsed settings sections and click
visible switch labels rather than the hidden checkbox underneath their styled
track. Core tests cover the switch matrix, configuration/response failures,
causal errors, retry recovery, valid 2XX
responses, cancellation, profile fallback, diagnostics and editor cache hits.
They also cover null-prototype/cyclic thrown values, throwing accessors,
provider AbortErrors versus actual caller cancellation, Classifier local timeouts,
tool-continuation and cache failures, and Classifier rejected-body cleanup on final
failures, automatic retries, cleanup errors and indefinitely pending cleanup promises.
Real GraphProcessor split-run cases mix caught failures with successes in either
order and verify aligned failure flags, errors and normal-output array types.
Cancellation races also exercise a provider returning success after abort: no
successful model activity or cache entry may be published. Classifier deadline
tests cover late headers, late JSON reads, indefinitely pending transports and
disposing late responses; stream interruption must exclude partial LLM answers.
Keep response-read causes and HTTP statuses intact even if body cleanup fails.
The formatter regression creates real foreign-realm errors, including a nested
cause, rather than testing only same-realm objects with an AbortError name.

## HTTP body lifecycle verification

Media admission must match the JSON parser (`application/json` and `application/*+json`, not arbitrary `+json` suffixes). Check already-disconnected requests before installing stream listeners: authorization can await storage while the client disconnects, so relying only on future abort events strands parser capacity until timeout.

HTTP body lifecycle regressions live in `src/tests/body-admission.test.ts` in the API package. Test open uploads, not just complete buffers: overflow must return 413 before EOF, and cancellation must detach readers and close decoders before releasing permits. `body-reader.ts` owns bounded receipt; Express parses only the resulting finite stream. Never replace that boundary with a live Express parser, whose error path can drain an upload until EOF.

Reader saturation queues at most 64 paused requests for one second; byte-budget saturation still rejects immediately. Preserve the synchronous fast path, FIFO grant checks, original settings/correlation context, and overall receive deadline. If event-loop work delays both timers, report whichever deadline expired first; a late receive timer must not replace an earlier queue-capacity expiry. The body-reader reports the counted decoded size only after successful parsing and buffer cleanup; middleware commits that smaller reservation only on successful settlement. Keep cancellation/grant races and long-running handler ownership covered.

Keep deadline and discard-boundary checks deterministic with controlled clocks. The default-policy test verifies all 64 waiters and the 999/1000 ms expiry boundary without sleeping. Burst and settings-context tests use a longer test-only admission budget so host scheduling does not become a performance assertion; production timing is measured separately. Real HTTP tests still cover partial uploads, decoding, terminal responses, keep-alive reuse and shutdown. Reuse the common HTTP server harness, bound client requests, handle response errors, and wait for observable upload/queue events instead of arbitrary sleeps. Retain the delayed-response socket test because it verifies Node's actual flush/close behavior beyond the discard deadline.

For large rejected uploads, wait for the existing bounded discard before forwarding a parser error. Otherwise `Connection: close` can reset a client still sending its body, replacing the useful `413` with `ECONNRESET`. Cover the actual web-app preflight/body-limit route and a large upload paused before parsing. Keep the discard bounded at 250 ms, preserve the original request context through the wait, and never delay successful requests on this error-only path.

Use the same error-forwarding path for unsupported media types detected before admission. Those requests need the same bounded discard and terminal response as size or encoding failures. Count declared and decoded `413` rejections once, at middleware settlement; do not also increment the same counter in the admission controller.

Proxy fixtures must use the shipped body-size limit and assert the API's JSON error code, not only the HTTP status. Otherwise nginx's default 1 MiB rejection can make an API size-error test pass without reaching the API.

Authentication and web-app preflight denials also happen before body parsing. Send their terminal responses through `sendRejectedBodyResponse`; simply starting a discard and immediately sending JSON still races large uploads. `closeResponseConnectionAfterFlush` is only preparation for a later error formatter, which must use the same awaited response path. Successful requests do not enter either rejection path. Keep published/latest missing-app responses, authentication decisions, client disconnects during discard, and response-writer failures covered by the real HTTP tests.

## Project workspace lifecycle regressions

Project-ready assertions must exclude `.project.opening`. Loading placeholders
already have the requested title and can be `.active` before worker parsing,
dataset import and workspace commit finish. Selecting another tab at that point
correctly cancels the pending open; it is not a warm switch. The large-project
case in `node-editor-lifecycle.spec.ts` holds the second load behind a gate and
waits for the request to enter that gate before checking that its active placeholder
does not match the loaded-tab locator. It then releases the gate, waits for the
committed persistent tab and removal of opening placeholders, and verifies repeated
warm switches without extra requests, lost edits or mixed datasets. Cold-open
readiness uses the existing 120-second startup budget; warm-switch assertions
retain the ordinary 20-second expectation budget. Do not replace readiness with
sleeps, API-response counts, retries or a longer whole-test timeout.

Tree selection checks must use an overflowing folder list, not only a tiny tree. The `tree selection survives` browser case verifies that distant folder expansion stays in view, keyboard Enter/Space and Ctrl-click expand/collapse preserve the selected card, and reopening its own ancestor reveals the selected project again without reloading it. This catches scroll jumps from an overly broad expansion-map dependency as well as click-away deselection.

Keep opening and dirty-state behavior under the shared app owners (`useActivateOpenedProject`, `useWorkspaceHostOpenProject`, `useSyncProjectDirtyState`). Host wrappers may adapt IO, titles, Evaluation caching and executor policies, but must not duplicate activation or certify a recovered snapshot as clean.

Run the app hook/transition tests (`useLoadProject.test.tsx`, `useWorkspaceHostSave.test.tsx`, `projectActivationCoordinator.test.ts`, `staticDataCacheCoordinator.test.ts`, `projectEditorState.test.ts`, `workspaceTransitions.test.ts`, `projectUnsavedChanges.test.ts`) and the hosted web unit suite. Race tests must cover fresh opens versus tab activation, delayed path loads versus a newer selection, placeholder cancellation, edits/renames during hydration, and external rename followed by Undo. Include save failure and save-completion-after-switch cases; a successful older save must not clear newer edits. Also check scratch recovery without baselines, closing replacement tabs during IO, static-data edits during cache clearing and stale node callbacks after a tab switch. Cache failures must not poison later operations or mix independent workspaces.

Storage regressions also run `workspaceRecovery.test.ts`, `hybridStorage.test.ts`, `indexedDB.test.ts`, and `BrowserDatasetProvider.test.ts`: cover transaction abort after request success, quota/serialization failure with successful retry, atomic dataset replacement rollback, late dataset loads, inactive imports, project-scoped exports during tab switches, checkpoint forks on reload/duplicate, corrupt/missing records, and a recovery choice racing an older write. Hosted `deserialize-worker.test.ts` covers worker cancellation, timeout and subsequent usability; `editor-project-refresh.test.ts` covers deferred inactive refresh and a tab closed during preparation. A successful real project save must stay successful even when browser recovery fails.

The shared hook tests also exercise file-picker reopens of edited tabs and picker results arriving after a newer selection. The picker itself has no artificial deadline; cancellation guards apply to parsing/import after selection. Keep `browserFileInput.test.ts` in the verification set when changing asynchronous picker callbacks or native/browser IO signatures.

Required browser checks include `project-tree-activation.spec.ts`, `project-preview-mode.spec.ts`, `dashboard-save-button.spec.ts` and focused `workflow-tree-sync.spec.ts` cases. The activation test uses mocked workflow IO: it checks active/inactive edits, dirty indicators across page reload, saved-baseline reset only after persistence, resource-target restoration, delayed recovery cancellation, and reused-path identity rejection. Its static audio fixture verifies payload recovery despite a deliberately stale cache, then checks that a save retains the right project's payload. Inspect browser reports in `artifacts/playwright/`; no Kubernetes rehearsal is needed for these workspace UI changes.

The activation spec additionally uses two same-origin pages to verify isolated unsaved recovery and injects a checkpoint quota error to verify visible failure only while edits remain unsaved, truthful Save completion, and automatic retry. Its tree-selection case clicks actual padding on both sides of a nested project row, toggles unrelated folders and the selected project's ancestor, and clicks blank tree space: the selected card must remain and no extra project load may occur. Clicking another project must replace both row selection and the card. Run this focused check with `yarn studio-server:ui:observe test project-tree-activation.spec.ts --grep "tree selection survives"`. `indexedDB.test.ts` additionally closes the actual cached database without emitting a termination event and checks automatic reconnection, preserved records, and later writes; an aborted transaction must still reject. Mocked editor tests must call `mockHostedEditorBootstrap` so they do not depend on an ambient API's authentication or Evaluation library. Run the observe runner with `PLAYWRIGHT_HEADLESS=1` and `PLAYWRIGHT_SLOW_MO=0`. When browser downloads are unavailable, `PLAYWRIGHT_EXECUTABLE_PATH` can select an already installed Chromium; the runner then skips its automatic install (the explicit `:install` command still installs). This is a local testing override, not a release qualification shortcut.

Its missing-checkpoint case must verify the dashboard actually reveals the iframe, Retry loading retries hydration without writing defaults, the recovery dialog opens/closes, and explicit Start empty can reach a normal ready handshake. Unrelated bootstrap failures (for example, the shared Evaluation service) must offer Retry loading without proposing destructive workspace replacement. Seeing a failure only in console/network is insufficient: controls must remain usable before the normal editor bridge exists.

Also cover close/move during the deferred import itself, not just during file reads. Restoring a valid snapshot must preserve cached datasets and accepted revisions while recovering a missing saved baseline; a verified native snapshot must not require another disk read on every tab switch. `hosted-project-revision-tracker.test.ts` and `editor-project-refresh.test.ts` verify cancelled reload rollback, concurrent path moves, pruned tabs, and save exclusion during reload. A cancelled refresh emits no false load-error notification.

The activation browser spec opens the same project in two windows, saves in one, reloads the other's unsaved snapshot, and checks that its save still uses the original expected revision and preserves dirty state on a 409. It also saves successfully while browser recovery fails, reloads the previous checkpoint, and proves that the recovered tab still uses its earlier expected revision. Wait for the committed checkpoint itself before testing reload, not only the rendered status. Revision authority belongs inside the atomic workspace checkpoint, not a separate session/localStorage cache. Missing revision context must block in-place save until the existing Reload/Keep mine review completes; do not adopt legacy independent caches. Unit coverage restores a checkpoint's own authority after explicit selection, protects initial IO binds through loading-placeholder updates, and keeps provisional load/reload revisions out of durable recovery until registration/replacement succeeds. Identical background observations must not dirty recovery or produce unnecessary unload warnings.

The lifecycle spec's reload scenarios use `waitForWorkspaceCheckpoint` to read the selected IndexedDB checkpoint and verify the active project, complete ordered tab list and any expected unsaved edits before navigating. A visible tab does not acknowledge the debounced recovery write, and `pagehide` cannot guarantee asynchronous IO after document teardown. This prerequisite applies to clean tabs too, including failed-tree and deleted-sidebar-selection scenarios. The helper resolves the current iframe on each read, so successive reloads never reuse a detached frame. It observes normal persistence without forcing a flush, saving to the server or adding fixed sleeps; reload and independent sidebar selection assertions remain unchanged.

The activation and Temperature specs share the read-only checkpoint reader in `playwright-observe/helpers/workspaceRecovery.ts`; scenario-specific assertions stay in their owning specs. Activation reload checks verify the active tab and ordered tab titles as well as node positions, since matching geometry alone can acknowledge an older workspace. Its static-cache and inactive-recovery scenarios also wait for normal persistence before reload. Grouped browser storage retains the one-second idle debounce but schedules checkpoints at least every five seconds during continuous editing; this is a scheduling bound, never an IO durability promise. The fake-clock busy-edit regression must verify the periodic checkpoint and the final trailing edit, alongside explicit-flush, cancellation, backend replacement and failure/retry tests.

Project v4 includes an optional `data` string record for static file/image payloads, separate from plugin `attachedData`. Saves must pass the captured payload to the IO provider before any await; do not clear the static-data dirty flag after persisting graph metadata alone. Run `test/utils/serialization.test.ts` in core for round-trip and malformed-payload coverage, and the app save test for edits arriving during persistence. Older v4 files without this field remain valid.

The active `projectDataState` is persisted with the workspace's `project` group. Mount it in `RivetAppLoader` before legacy cache recovery, so a clear/hydrate failure cannot make the next reload restore another tab's residual cache. `useLoadStaticData` imports the old cache only when no authoritative payload exists, overlays concurrent edits, and rejects results after any newer activation, including same-project reload. Nonempty legacy cache imports remain dirty until a real save; recovery alone cannot certify that their payload reached the project file. Deferred Monaco cleanup must recheck that the project is still closed both before and after importing the cleanup module; an immediate reopen may be using those models again.

## Node settings ownership regressions

The canonical [editor-session and Monaco contract](../MONACO-EDITOR-SURFACES.md#node-settings-ownership)
covers cloned project/graph/node IDs, irreversible callback lifetimes, synchronous
canonical edits and warm-buffer limits. [Workspace state](../EDITOR-WORKSPACE-STATE.md)
owns activation, dirty baselines and isolated browser recovery; these guarantees
apply to desktop/custom providers too, not just Studio Server.

Run the focused `NodeEditorSessionContext.test.tsx`, `nodeEditorSession.test.ts`,
`codeEditorModelCache.test.ts` and `nodeLibrary.test.ts` owner suites, then the App
typecheck and affected App/web suites. The root `yarn test:app` includes component
TSX tests; direct workspace `test` alone does not.

For the browser gate, use a fresh production build/preview rather than HMR,
set `PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0` and `PLAYWRIGHT_BASE_URL` to
that preview, then run:

```sh
yarn studio-server:ui:observe node-editor-ownership.spec.ts node-editor-lifecycle.spec.ts project-tree-activation.spec.ts project-preview-mode.spec.ts dashboard-save-button.spec.ts
```

Inspect `artifacts/playwright/` for the current run. Tests must retain autofocus
and check both visible text and saved/recovered node data, including immediate
switch/Save/close, Undo/Redo while focused, authoritative reload, read-only variants
and AI completion after switching or cancellation. These browser fixtures mock
hosted IO and do not certify a production backend or native file dialog. No
database migration or Kubernetes rehearsal is needed for these editor changes.

## Setup commands

- `corepack enable`
  - makes the repository-pinned Yarn release available on a fresh machine
- `yarn install --immutable`
  - installs every Rivet and Studio Server workspace from the root `yarn.lock`
  - uses the repository-pinned Yarn release and PnP linker
  - fails when package manifests and the lockfile disagree
  - is the only supported dependency installation path; do not add nested
    lockfiles or package-local installs
- `yarn studio-server:build`
  - builds the Rivet packages required by Studio Server, then all five Studio
    Server workspaces in dependency order
  - is the fastest complete check that workspace exports and generated outputs
    line up after a cross-package change
- `yarn studio-server:setup:k8s-tools`
  - uses `RIVET_K8S_HELM_BIN`, system Helm on PATH, or an existing cached copy without a network request
  - only when none is available, downloads the pinned Helm release into `.data/tools/helm/` and verifies its SHA-256 checksum
  - retries transient download failures with a bounded timeout; failures report the asset URL and underlying cause
  - use this when you want Kubernetes verification or the local Kubernetes launcher to work without a system Helm install

## Decision AI question Instructions

Decision AI question image Instructions are shared Core behavior, not a hosted
override. Use Image/Text → Assemble Message (User) → Question Instructions;
Assemble Prompt optionally combines already assembled messages. Only verified
Jev models and OpenAI `gpt-6-luna` support question-local images; State remains
the shared-evidence input. Criteria remain text/JSON. See
[the implementation contract](../CLASSIFIER-NODES.md#images-in-question-instructions).
`decision-question-images.spec.ts` checks both image wiring forms and text-only
messages passed through Array, using actual browser graph execution and recorded
outputs without paid provider calls. Empty typed image/message arrays fail early.
The same fixture also selects Bounding Box, restores hidden Choice settings on
type changes and executes a criteria-free Box definition. Box currently requires
Jev 1.14 (including its verified aliases) and an image visible to that question;
unsupported Profile candidates fail before HTTP. See
[Bounding Box contracts](../CLASSIFIER-NODES.md#bounding-box-questions).

The shared editor's `wire-viewport-culling.spec.ts` runs isolated crossing,
backwards-curve and authored-bend fixtures through real pan, wheel zoom in/out and
resize gestures, checking visible SVG geometry as well as off-screen culling and
re-entry. It needs no API or
model credentials. See [canvas connection visibility](../CANVAS-INTERACTIONS.md#connection-visibility-during-panzoom)
for the cached route-bound contract shared with desktop.
The wire geometry, candidate and hook-lifecycle tests are discovered by the
official `yarn test:app` runner. The browser spec is enrolled in the balanced
editor CI shards via `scripts/ci/editor-test-shards.mjs`; keep that inventory and
its coverage assertion in sync when renaming or adding browser scenarios.
Canvas-only checks need no Kubernetes rehearsal.

## Versioning

The five private `@valerypopoff/rivet-studio-server-*` workspaces form one
Studio Server product and use one lockstep package version. Their manifests
are authoritative. `yarn studio-server:verify:repo-structure` rejects version
drift between the API, web, executor, shared, and bootstrap manifests; root
`yarn test:style` also executes that same owner.
Bump all five manifests together even when only one workspace has runtime
changes. Run the repository-structure check before building a release candidate.

Review [changes since the last server version bump](../PACKAGES.md).
Use a patch for compatible fixes and a minor bump for new capabilities,
including operational endpoints such as the [release echo](release.md#production-execution-smoke).

These private package versions are release metadata, not npm publication or
container selectors. Studio Server images are built together from one Git
commit and promoted by immutable OCI digest. The Helm chart's `version` and
`appVersion` are separate chart metadata and must not be changed merely to
bump the private workspace manifests.

The managed runtime schema version is owned by
[`schema-migrations.ts`](../../packages/studio-server-api/src/routes/workflows/managed/schema-migrations.ts).
Keep both ordinary `workflowSchema.compatibility` bounds equal to that version,
independently of package versioning. The native Helm regression checks the
rendered serving settings against the migration owner. The promoted release launcher
still derives exact migration and allowed reader windows from the immutable
manifest; predecessor compatibility remains a separate contract, not permission
to leave new-build chart defaults on an older schema. The Kubernetes contract
tests exercise both an ordinary exact-version migration and a lower
serving-only rollback floor.

[Recording durability](recording-durability.md) documents acceptance,
recovery and mixed-version activation rules. An additive schema alone does not
make an old garbage-collection owner safe for pending handoffs.

## Main commands

Use [the installation guide](../../deploy/studio-server/README.md) for environment
variables, immutable Compose releases and recovery. The root `yarn dev` command
starts the desktop app. For the server use the following from the repository root.

| Command | Purpose |
| --- | --- |
| `yarn studio-server:dev:local-storage` | Start development with private PostgreSQL and MinIO. |
| `yarn studio-server:dev:external-storage` | Use the configured external database and bucket. |
| `yarn studio-server:dev:down` | Stop the local-storage development stack. |
| `yarn studio-server:build` | Compile dependencies and services. |
| `yarn studio-server:test` | Run the non-browser server suite. |
| `yarn studio-server:verify:repo-structure` | Check package versions, layout and launcher contracts. |
| `yarn studio-server:verify:migration-ledger` | Check [imported source ownership](monorepo-migration.md). |
| `yarn studio-server:verify:kubernetes` | Validate the chart locally. |

Use the [dependency audit guide](../DEPENDENCY-AUDIT.md) when changing the
lockfile or a security exception.

`yarn studio-server:clean` is intentionally Docker-volume-safe but Docker-host-wide. It first prints the selected Docker context/endpoint, a concise Docker disk summary, and counted stopped-container, custom-network, and image inventories (showing at most 20 rows from each inventory). Docker evaluates the latter two inventories for unused resources only at prune time. Run `yarn studio-server:clean -- --dry-run` to stop there. An interactive terminal must then type `PRUNE`; automation must pass `--confirm-host-prune`. The command rejects remote or unknown endpoints before Docker preflight unless the caller also supplies both `--allow-remote-docker-host` and `--confirm-host-prune`. When it resolves the currently selected context, it pins that context on every later Docker invocation so a concurrent `docker context use` cannot retarget the cleanup. This prevents an inherited Docker context or `DOCKER_HOST` from silently cleaning another machine.

The authorized cleanup can remove stopped containers, unused custom networks, unused images, and unused builder cache for **any** project on the selected host. It does not pass `--volumes`, run `docker volume prune` or `docker system prune`, or invoke Compose teardown. Local Compose volumes that may hold Postgres data, app data, workspace cache, or runtime-library state are preserved; filesystem workflow and recording host paths are also outside Docker's prune surface. The tradeoff is that stopped-container metadata/logs are lost, stopped stacks may need to recreate/pull images, and custom/dev builds may rebuild layers. `yarn studio-server:verify:clean` tests this contract without contacting Docker; a failure during a real prune stops subsequent steps and reports the already-completed, non-reversible cleanup.

## Proxy DNS recovery and health

`kubernetes-runtime-control-local.mjs` is the local functional fixture for the
runtime-HA profile. It reuses the managed PostgreSQL/MinIO fixture and supported
retirement/transfer adapters, accepts only a loopback API and a fresh
`rivet-runtime-control-*` namespace in an explicitly allowed
`rivet-runtime-ha10-*` local context, and requires seven simulated-zone nodes
(six proxy hosts plus surge). Supply the ordinary `RIVET_K8S_RELEASE_GATE_*`
configuration with immutable local-registry image references and
`RIVET_RUNTIME_CONTROL_BASELINE_IMAGES` pointing to the old image-map JSON.
Set `RIVET_RUNTIME_EDGE_PROFILE=compact` only for a fresh isolated two-proxy
fixture: it needs at least three local proxy/surge hosts and exercises 9 -> 6 -> 9.
The default remains regional, seven hosts and 13 -> 10 -> 13. The report records
the selected policy. Neither fixture proves GKE timing, representative capacity,
or a regional-to-compact edge change; qualify those separately before deployment.
Optionally supply `RIVET_RUNTIME_CONTROL_NEXT_IMAGES` for a second, genuinely
different immutable API build after consolidation. Without it the serial
singleton stage proves replacement only, not mixed-image compatibility.
Use a separate workspace kubeconfig, never production credentials. It exercises
old-to-bridge 13 pods, transfer to ten, actual maintenance-volume bytes, an embedded
export, cold proxies and published schedule/recording/browser OAuth/action with
developer Services absent, cold execution replacement with a ready surge while
both developer Services remain absent, serial control replacement and reverse
transfer. The cold-proxy check waits for the actual old UIDs to disappear;
Deployment rollout completion alone can leave a terminating process. Its marker
is retained in subsequent rendered values rather than weakening template matching.
The same-image serial stage is not a second mixed-version certificate. The
fixture retains its namespace for exact-identity diagnostics/cleanup and writes
`runtime-control-local-report.json`; a failed primary stage stays failed.
Do not convert this report into provider or promoted-source evidence.
After a permitted singleton developer outage, the fixture polls only a safe
`GET /api/config` through the real edge before submitting new maintenance work.
A ready Pod can precede Service/UI-auth routing propagation. Only this expected
developer GET is recoverable. Recovery checks every proxy in the selected profile
(six regional or two compact), not a hard-coded regional count. The independent workflow/web-app/edge-health
observers remain strict. Never retry a failed POST or combine an earlier failed
window with a later successful one. Execution retirement
selects the actual `api` or combined `backend` container from the Pod spec.

On Windows, point `RIVET_K8S_KUBECTL_BIN` at the native executable rather than a
process-spawning package-manager shim. A shim may exit on cancellation while its
port-forward child continues to hold the test port. Observe actual child exit
before deleting the owned fixture; never terminate unrelated kubectl processes.

This fixture initializes only its fresh Minikube hostPath maintenance claim with
the API user's ownership and pins that PV to its actual host. It never changes
a production volume or weakens the non-root application security context.
The ownership-transfer adapter rejects node-local PVs without exact one-host
affinity: `ReadWriteOnce` alone cannot preserve hostPath bytes across nodes.

Proxy startup fetches the authenticated, read-only
`GET /internal/app-settings/proxy-config` snapshot before starting Nginx. The
migration request barrier must permit this exact method/path during migration
maintenance and local-selection restart/validation fences; otherwise recreating
the proxy while storage is paused locks operators out of the recovery UI. The
route still requires proxy authentication and returns `Cache-Control: no-store`.
Do not broaden this exception to other internal routes, writes, or public GET
execution routes. `api-profile.test.ts` recreates combined/control API apps after
persisting each fence and checks unchanged settings/journal bytes, rejected
credentials, method/path lookalikes, and continued execution/write fencing.
`vm-migration-maintenance.test.ts` checks exact-route drain accounting and permits
the recovery read without clearing or rewriting a damaged maintenance marker.
These tests read only test-owned temporary journal/marker artifacts, not
implementation source, and carry the required `test-style: fixture-read`
annotations; see [repository test guardrails](../BUILD-AND-CI.md#yarn-teststyle).
The companion executor startup configuration exception is also exact `GET` only;
its loopback, proxy-token and executor-token requirements remain unchanged.

Proxy service destinations use four named upstream groups (web, control API,
execution API and executor) in the development, Compose production and packaged
image templates. Each group has a shared-memory `zone` and `server ... resolve`.
Nginx refreshes DNS in the background (`valid=30s`, `resolver_timeout 5s`), retaining
known peers across transient connection refusal, SERVFAIL or dropped DNS packets.
Requests do not wait for those refreshes. Do not regress to variable URLs containing
service hostnames: after their cached answer expires, request-time resolution can
make healthy backends unavailable during a shared DNS outage. Route variables must
name the groups, retaining original origins separately for redirect rewriting.

This requires open-source Nginx 1.27.3 or newer; shipped proxy images and local dev
Compose pin `1.27.5-alpine`. Shared peers survive a configuration reload. An
authoritative NXDOMAIN removes obsolete peers, and a cold proxy without a resolved
API stays unready until DNS recovers. Keeping a known address cannot make a dead
backend healthy, discover a new address while DNS is down, or protect PostgreSQL,
object-storage or external-provider DNS. No cluster DNS configuration, retries of
uncertain workflow POSTs, or cached application responses are introduced. A service
IP replacement may briefly interrupt requests but must recover without a proxy
restart. These are local proxy guarantees, not a new GCP qualification receipt.

The dev proxy health check exercises `/` through the normal UI authentication gate
and separately checks the web service. Both must return HTTP 200; a login page is
valid, but cannot conceal a failed web service. No credentials or auth bypass are
introduced. The auth prefix rewrite preserves nested paths and query strings, and
explicit redirect rules retain the original upstream redirect behavior.

Run `node deploy/studio-server/scripts/verify-proxy-dns.mjs` with Docker available
after modifying these routes. It uses an isolated network and disposable mock
containers with the real templates. The fixture explicitly allocates and verifies
a private `/24` subnet before assigning fixed mock addresses; it safely retries
another private range when an existing Docker network overlaps. This is required
because Docker rejects `--ip` on its automatically addressed bridge networks.
Before the outage checks, real API/execution POSTs must preserve their bodies,
increment acceptance exactly once and report distinct backend TCP connections.
The mock assigns one stable identity per actual socket; OS source-port reuse is
not a test failure. These upstreams explicitly disable idle socket
caching with `keepalive 0`: Nginx 1.29.7+ otherwise reuses sockets that API
withdrawal can close just before a POST arrives, producing a rollout 502.
The tradeoff is one internal TCP connection per request. Active responses,
streams and WebSocket upgrades retain their normal lifetimes; no request retry
is added. Web/executor upstream caching and shared DNS refresh keep their existing
configuration. The source-only proxy-image contract guards the same policy early.
It verifies API/web/execution IP replacement without Nginx reload, recovery within
45 seconds, health failures/recovery, auth, redirects, POST bodies, SSE, and
WebSocket upgrades. A controlled DNS server induces outages beyond the actual
30-second TTL: all three templates face connection refusal, and the image also
faces SERVFAIL and silent timeouts. Every availability sample must succeed without
client retries; the separate execution mock counts accepted POSTs to detect
replays. An old request-time-resolution negative control must fail the same outage.
Warm reload, cold-start failure/recovery and NXDOMAIN removal/recovery are separate
checks. Reload verification records worker IDs and requires a successful readiness
response from the new worker during the outage; success from the draining worker
alone is insufficient. Debugger and executor upgrades verify the upstream path
and backend identity both before and after IP replacement, not just HTTP 101.
The fixture removes only its recorded local containers and the network ID returned
by its successful creation command; a network that was never created is not
removed. Cleanup attempts every remaining resource even if one removal fails.
Removal failures fail verification, retain resource identifiers in diagnostics,
and preserve any original test failure rather than masking it. The focused proxy
contract tests exercise cleanup success, partial failure and failed startup without
Docker or a cloud account.

The image outage also runs `yarn studio-server:ui:observe proxy-dns-availability.spec.ts`
with `PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0` and a loopback-only fixture URL
after the DNS TTL has expired. It checks browser navigation, authenticated POSTs,
readiness, executor WebSockets and rejected anonymous access. Require a fresh report
under `artifacts/playwright/`; the spec is skipped outside this fixture. The runner
uses installed Chromium or installs Playwright's browser; set
`PLAYWRIGHT_EXECUTABLE_PATH` only to a compatible local browser if needed. Also run
the API proxy-image contract tests, VM TLS and trusted-client proxy fixtures after
changing these routes. The existing deployment-contracts gateway CI lane runs the
expanded DNS fixture, including this headless browser check; no paid cluster is
required. That lane uploads `proxy-dns-browser-<sha>` diagnostics on success or
failure (seven-day retention).

Local verification on 2026-10-19 passed: all three proxy templates, five
35-second outage windows with zero failed availability samples or duplicate
execution POSTs, the old-routing negative control, reload/cold/NXDOMAIN/address
recovery checks, and one headless browser journey. The 21 proxy contracts, local
Kubernetes contracts/renders (318 passed, one platform skip), cutover/executor
tests (237 passed, seven platform skips), trusted-client proxy and HTTP/TLS
fixtures also passed. The first sandbox-restricted cutover attempt could not
start its fixture children; the unchanged suite passed outside that restriction.
Formatting, test-style, workflow policy, monorepo structure and documentation
links passed. Test containers/network were removed; no GCP rehearsal or production
access was used. This is source-level local evidence, not published-image or
provider qualification.

## Environment loading

Use the supported commands and settings in [Server stack](server-stack.md) and
`deploy/studio-server/.env.example`. Local storage means private PostgreSQL and
MinIO containers; external storage means an explicitly configured PostgreSQL/S3
installation. Both use the same managed repositories and split runtime roles.

- The launchers select `.env`, then `.env.dev`, unless the shell sets an explicit
  `RIVET_ENV_FILE`. Keep that file private and preserve existing installation keys.
- The supported container launcher forwards normalized connection, identity and
  UI-auth settings. It does not attach the entire dotenv to every container.
  Workflow/provider credentials belong in Settings -> Environment variables.
- App Settings are encrypted PostgreSQL rows. Startup requires the deployment
  storage row prepared by the migration task; the serving API verifies the schema
  and must not seed missing deployment connections or import old JSON files.
- Prefer a dedicated `RIVET_APP_SETTINGS_ENCRYPTION_KEY`; `RIVET_KEY` is a supported
  fallback. Rotation first distributes the new key as a secondary, then switches
  the primary, and removes the old key only after all processes use the new one.
- Storage connection changes require the supported restart/rollout procedure.
  They do not copy data.
- Runtime-limit and route changes use authenticated settings snapshots; the proxy
  validates and reloads its configuration. The editor executor obtains its
  configuration through its authenticated loopback API, not local JSON files.
- Settings -> Environment variables overrides apply to new executions; an active
  run retains its captured overlay. Browser-visible variables require explicit
  opt-in, and protected credential names remain denied. Never expose storage,
  database, signing or encryption credentials to browser code.
- Workflow code remains trusted server-side code. Process isolation protects API
  responsiveness; it is not a secret-isolation sandbox.
- The launcher-owned topology is `replicated`, with explicit `control`,
  `execution` and, when enabled, `evaluation` API profiles. Runtime-library
  endpoint/editor tiers remain separate, with the job worker owned by control.

## Compatibility matrix

| Installation         | Persistent storage                                   | Runtime                                                                    |
| -------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------- |
| Local development    | Private PostgreSQL and MinIO                         | Control and execution services; editor executor with control               |
| External development | Explicit PostgreSQL and S3-compatible bucket         | The same managed services                                                  |
| Staging/production   | Verified PostgreSQL and S3-compatible storage        | Immutable releases with admission and rollout guards                       |
| Offline migration   | Existing filesystem or SQLite source copy            | Verified import into an empty managed target                               |

`filesystem`, SQLite settings, combined/single-host serving and automatic local
upgrade are retired. The `local-docker` database label means PostgreSQL, not
SQLite. A missing managed configuration fails startup rather than choosing a
local store. Container checks do not replace Kubernetes routing, replacement or
scaling qualification.

## Local Kubernetes launcher

Follow the [local rehearsal](kubernetes.md#local-rehearsal) for an isolated context,
private PostgreSQL and MinIO, and safe teardown.

## Observable Playwright flow

For a routine headless check, start the application under test, then run
the relevant spec. Install the runner's browser once with
`yarn studio-server:ui:observe:install` if needed.

```powershell
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
yarn studio-server:ui:observe
```

Set `PLAYWRIGHT_BASE_URL` for a non-default address. Inspect traces and
screenshots in `artifacts/playwright/` when a step fails.

Routine browser recovery is deliberately invisible, including while a checkpoint is pending or after it commits. `WorkspaceRecoveryStatus.test.tsx` covers silent automatic retry, warnings only for persistently unprotected unsaved work, dismissal after actual project Save, memory-only storage without disabled controls, and unload protection while no panel is rendered; its scoped Node import adapter unwraps Atlaskit's CommonJS button export without changing the production component. `workspaceRecoveryRetry.test.ts` uses deterministic timers to check current-snapshot retries, bounded backoff, pointer-only repair, non-overlapping attempts, unmount/retirement cancellation, and nonretryable corrupt authorities. Its native timer receiver regression guards against browser-only `Illegal invocation`: injectable timer defaults must wrap native functions, never call copied `setTimeout`/`clearTimeout` methods on a plain scheduler object. `useInitializeWorkspace.test.tsx` checks transient bootstrap retries and the explicit Retry loading path; neither may flush defaults over an unreadable selected checkpoint. The project activation browser suite waits for matching node positions in the persisted checkpoint rather than a success notification, verifies silent transient writes and session-object reacquisition, and checks that real project Save removes a recovery warning without a misleading error toast. The recovery chooser is tested from blocked bootstrap only, preserving the original records and frozen independent-window selection. Never automatically select an unrelated or older checkpoint to make an error disappear, and never delete unsaved recovery records to relieve quota. Keep genuine unsaved-work warnings actionable; hiding routine status must not disable background writes or unload safeguards.

The focused evaluation accounting check is `yarn studio-server:ui:observe evaluation-metrics.spec.ts`. It runs the shared profile/tool fixture through Browser execution and the real Node executor, checks unavailable-cost presentation, and reloads both runs to verify durable evidence. See [execution event accounting](../EVALUATIONS.md#execution-event-accounting) for the fixture contract and API/CLI lifecycle coverage.

`graph-port-rename.spec.ts` uses mocked hosted-project load/save endpoints to rename Graph Input and Graph Output IDs through the editor. It parses every saved project to verify collision ownership, input defaults and port order, output fan-out and bend metadata, unrelated connections, and recursive callers. It also verifies exact persisted graph restoration through Undo and Redo. The companion App characterization tests cover non-UI boundaries that are impractical to author in the browser fixture: absent current graphs, exact/disabled boundary IDs, frozen inputs, same-graph multiple callers, collision ordering, and merged recursive output restoration.

The repo now includes a headed Playwright workflow for frontend debugging and demos where you want to watch the browser actions live.

Current behavior:

- `yarn studio-server:ui:observe` launches Chromium in headed mode with `slowMo`, trace capture, video capture, and HTML reporting enabled
- `yarn studio-server:ui:ci` is intentionally separate from the interactive observer: it starts a fresh Vite preview of the built hosted frontend bound explicitly to IPv4 `127.0.0.1`, runs the explicit spec files enumerated in `packages/studio-server-web/playwright.ci.config.ts` headlessly, and retains trace/video/screenshots only on failure. CI restores the same-commit `studio-server-web/dist` from its build job; locally run `yarn workspace @valerypopoff/rivet-studio-server-web run build` first. These cover output paging, dashboard contracts, portable project-bundle downloads and local execution, sidebar wrapping, streaming nodes, project activation, node-editor ownership/lifecycle, and optional numeric editing. Testing the bundle avoids HMR and thousands of source-module requests per isolated context, which can exhaust local socket buffers. Keep Vite CLI options directly after `run preview`; an extra Yarn `--` separator prevents Vite from receiving the host binding and makes Playwright's IPv4 readiness probe time out. The configured `PLAYWRIGHT_CI_PORT` is also passed to Vite so the readiness probe and server cannot silently diverge. Ordinary developer observation can still target a live Vite host.
- Browser observations that seed a project in local browser storage must also use `mockHostedEditorBootstrap` for the read-only configuration and evaluation-library requests. This keeps the observation about editor behavior rather than the authentication state of an unrelated API process on the developer's machine. `waitForDashboardReady` waits for both the loading overlay to disappear and the workflow-library shell to become visible: checking only that a possibly absent loading overlay is hidden can race the initial React mount and make later sidebar assertions flaky.
- the reusable Studio Server verifier runs that same explicit browser set in the `editor-regression` job after the hosted build. It installs Chromium, uploads `artifacts/playwright/` on failure, and the final verifier rejects a skipped or failed applicable browser job
- the runner loads the same `.env` / `.env.dev` file as the Docker scripts, so UI-gated hosts automatically reuse `RIVET_KEY`
- unless `PLAYWRIGHT_BASE_URL` is already set, the runner targets `http://127.0.0.1:${RIVET_PORT}` from your env file, defaulting to `8080`
- the main hosted-editor observable spec uses mocked workflow/project API responses to open a two-node project, then visibly exercises the hosted editor focus, copy, cut, and paste path without mutating workflow storage
- trace, video, screenshots, and the HTML report are written under `artifacts/playwright/`
- `llm-temperature.spec.ts` uses two projects with cloned graph/node IDs and
  mocked workflow storage to cover incomplete exponent input, sequential typing
  with trailing zeroes, decimal/zero precision, clearing optional
  Temperature, immediate saves and tab switching, required-field invalid drafts,
  Undo/Redo, settings close/reopen and committed unsaved recovery after reload.
  Legacy saved variants load as empty read-only Temperature without making the
  project dirty; returning to current settings retains the current value.
  It also verifies rounded unit conversion and parent-clamped values after blur,
  including rejection that leaves the stored value unchanged, and Prompt Designer's
  actual preview requests against an owned loopback-only mock provider, cloned
  attachment identities and restarting/closing a delayed preview.
  Run headlessly with `PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0`, and
  `yarn studio-server:ui:observe llm-temperature.spec.ts` against the current
  checkout. Core's `test/model/chat-v2/temperature.test.ts` covers profile
  normalization, historical repair, input validation, serialization and both
  SDK transports including actual mocked provider wire bodies. Legacy YAML
  tests inject `null` and `.nan` after serialization and verify repair on load
  for main node data, saved variants and node-library source variants. A full
  Profile → JSON recovery → Chat pipeline check also proves an unset value is
  omitted from requests instead of resurrecting Chat's creation default. App's
  `src/components/editors/numberEditorValue.test.ts` covers optional/required
  blanks, fractional precision, integer unit conversion and overflow. These
  checks are supplemented by
  `src/components/promptDesigner/usePromptDesignerRunActions.test.tsx`, which
  holds settings lookups and transport responses past restart, attachment
  change and unmount (including A → B → A and a transport ignoring abort).
  Only the current request may update the result or clear its progress state.
  All these tests use no real provider credentials or production project writes. The
  Temperature browser scenarios are also included in the CI browser gate.
- `watch-conditional-remote.spec.ts` runs a real Node processor and debugger
  WebSocket against the hosted editor with a controlled local LLM stream. It
  covers a conditional producing Subgraph feeding two calls to the same Watch
  graph with different field arguments, parallel branches, and independent
  conditional Stops. Keep assertions for live delivery, caller-pinned
  first-three/Terminal pages, inline/fullscreen output, final-only ordinary
  consumers, and replay of the host-recorded execution. This catches missing
  execution history at the producer boundary; broadening the editor's history
  selector cannot repair a stream that was never forwarded. On Windows, this
  fixture retries only an explicitly observed pre-mount local navigation or
  Vite script failure (`ERR_NO_BUFFER_SPACE` or
  `ERR_INSUFFICIENT_RESOURCES`); it does not retry editor, debugger,
  execution, history, or replay assertions.
- `watch-streaming-output.spec.ts` seeds isolated editor projects and verifies
  live named-input streaming into a once-called Subgraph (also at two levels),
  final-only ordinary consumers, nested Stop, and retained inline/fullscreen
  Watch pages after navigation and recording export/replay. Core regressions also
  cover startup failure/exclusion buffers and late callbacks across processor
  reuse with two simultaneous Subgraph consumers; these must not manufacture
  additional history pages in another invocation.
  Its SSE producer is held open until the browser observes branch execution;
  the evaluation-library fixture is isolated from server authorization.
  It also verifies
  streaming-wire arrows, chunk port labels, a dynamically derived named
  Subgraph output connected to Watch, the default overflow policy, and
  contextual scheduling controls. Run it against a target built from the current
  checkout. Core's `GraphProcessor.asyncBranches.test.ts` and
  `StreamingOutputWatch.test.ts` separately cover execution ordering, cancellation,
  first-Stop selection, snapshot isolation, exclusions, direct/nested/Data Bus
  Subgraph and Referenced Graph Alias output propagation, and final-only
  conditional Graph Output, frozen, duplicate, split, and Error-output named boundaries,
  plus subgraph cost accounting and rejection of **Start Async Branch** nodes
  with runnable downstream work
  at every nested Watch-Subgraph depth. Ordinary awaited Subgraphs remain valid inside a Watch;
  detached async work must start only after Stop returns to normal execution.
  The editor applies the same check while wiring when its local project graph is
  available, including recursively referenced local Subgraphs; Core remains the
  fail-closed authority for manually edited, cached, remote, or otherwise
  incomplete project topology.
  `getEditorRunFromPlan(...)` is the shared local/remote partial-execution guard:
  starting from **Watch streaming** may reuse the upstream producer's saved
  final output once, but a repeated branch node, **Stop watching streaming**,
  or a node after Stop must not be planned by preloading the Watch boundary. Keep
  the planner's error actionable: run from Watch for the final snapshot, or from
  the producer for a live stream. Core independently rejects direct/runtime cache
  injection into an active Watch source, boundary, or repeated branch.

- The Streaming node group contains **Stream value**, **Catch streaming chunks**,
  **Watch streaming**, and **Stop watching streaming** only, in that display
  order. This is an explicit menu order, not an alphabetic rename of node types;
  existing `watchStreamingOutput` and `stopWatchingStreamingOutput` graph data
  must remain readable. Stream value is
  an ordinary pass-through node that publishes one Core `onPartialOutputs` event;
  Graph Output and Subgraph keep their existing final-result contracts. Catch
  registers a once-only processor boundary for one source port: it snapshots
  the first N updates, ignores an identical terminal duplicate, commits one
  ordinary output when N arrives or the source ends, and never schedules a
  repeated Watch branch. Its count is runtime-clamped to 1..1024; Conditional
  and Many modes are rejected. If the producer fails before N chunks, Catch
  does not release a partial array as a successful ordinary value. Keep
  `StreamingWatchTopology` demand tracing in
  sync for both Watch and Catch so named inputs and same-/cross-project Subgraph
  outputs reach them before child completion. A child failure after an early
  emission remains a failed run; previously started caller side effects cannot
  be undone. Verify same-/cross-project early delivery, count=1 exactly-once
  downstream execution, short streams, duplicate final values, and replay.
  Their canvas headers share the wave icon in `NodeTitleLabel`; the two new
  serialized types are `streamValue` and `catchStreamingChunks`.
  Wire arrows are presentation-only and require a known partial-producing
  source; a normal value connected to Watch or Catch remains a plain wire and
  is delivered only at completion. The authenticated cross-project preview
  includes only Graph Output node IDs proven streamable by the server's full
  target topology. Derive those IDs with the target project's registered
  built-in provider plugins as well as core nodes; otherwise a provider stream
  can run correctly but its cross-project wire loses its arrow. Unavailable
  external plugins remain unmarked rather than guessing. Probe all graph
  boundaries in one topology pass, not one full-project traversal per graph;
  retain graph IDs as data keys without prototype inheritance. The browser keeps
  this hint outside the serializable
  `Project` state, so previews still disclose no executable node configuration
  or datasets. Core runtime topology remains permissive for ordinary final
  values; never use the arrow filter to gate Watch/Catch execution.

Managed-state safety:

- most browser-visible specs should stay non-mutating and prefer mocked API responses when the behavior under test is modal/controller/UI wiring rather than storage persistence
- every spec must seed or intercept the workflow state it needs; an empty workflows volume with no pre-existing folders or projects is the supported suite baseline
- hosted-editor shortcut/focus coverage should also prefer mocked workflow/project routes when the behavior only needs an open project shape, not durable workflow storage
- browser-only fixture assets must resolve from direct `studio-server-web` dependencies; observable specs must not use another workspace's `package.json` as a module-resolution anchor
- mutating workflow specs are blocked against Storage-tab `Object storage` mode unless `PLAYWRIGHT_ALLOW_MANAGED_MUTATIONS=1` is set explicitly
- specs that assert managed virtual workflow paths should call the managed-mode guard and skip under filesystem stacks; filesystem runs should not be expected to produce `/managed/workflows/...` save paths
- shared Playwright workflow helpers use Playwright's request context for setup and cleanup, not `page.evaluate(fetch(...))`, so they go through the same proxy-auth path as the real browser shell
- if a mutating spec creates real workflow state in managed mode, it is responsible for explicit cleanup before the run finishes

Typical usage:

1. start a disposable development server with `yarn studio-server:dev:local-storage`
2. if this is the first Playwright run on the machine, run `yarn studio-server:ui:observe:install`
3. run `yarn studio-server:ui:observe`
4. if you want the Playwright Inspector alongside the browser, run `yarn studio-server:ui:observe:debug`
5. after the run, open `yarn studio-server:ui:observe:report`

Windows PowerShell override example:

1. `$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8086'`
2. `$env:PLAYWRIGHT_SLOW_MO='500'`
3. `yarn studio-server:ui:observe`

### Subgraph output-pruning verification

Canvas connection pruning must distinguish an unavailable Subgraph definition
from a resolved graph with no ports. Cross-project previews are asynchronous;
older saved callers may not contain `targetBoundary`. Until the exact
project/version/graph resolves, preserve their persisted connections and do not
mark the caller dirty. Preview failure or a missing local/external graph is not
permission to delete wires. A saved external boundary remains the authored
contract even when the preview fails or changes, but it can predate a newly
connected additive port. Pruning external wires therefore requires the exact
version's graph preview, even when a saved boundary exists; genuinely stale
ports in a resolved contract still use the existing pruning behavior.
`connectionValidation.test.ts` covers these cases and latest/published key
isolation. `cross-project-subgraph-loading.spec.ts` holds or rejects each
version's preview, checks clean tabs and rendered ports/wires after resolution,
then checks exact saved connections through mocked storage. It runs in the CI
editor lane and requires no real project writes or model calls.

The same availability rule applies to node-edit reconciliation, including the
node at the other end of the edited node's wire. Unknown Subgraph ports preserve
existing wires; restoring a recoverable wire still requires confirmed ports on
both ends, and a known removed port on either peer still breaks the connection,
even if the other peer's definition is unavailable. Keep this rule
shared with canvas pruning rather than adding loading delays to edits.
Legacy reference reloads clear their old closure before loading, then merge
their results with independently loaded, version-keyed Subgraph previews.
A failed reload must not erase those previews. Subgraph controls and canvas
ports use one shared, version-keyed preview cache: a control must not retain a
private preview that shadows a newer refresh from another control. A shared
cache reset reloads current definitions; unavailable definitions continue to
preserve authored wires in the meantime.
The browser regression also edits both connected peers before preview completion
and releases successful/failed legacy-reference loads after the preview arrives;
the caller's ports, wires and clean saved state must survive both orderings.
Shared-refresh cases keep two Subgraph controls mounted, refresh one of them,
and verify both display the same current target without dirtying the caller.
Creating or rewiring a connection to a newly discovered external input or output
persists its reconciled boundary in the same graph update as the wire. This is
an authored command, not an automatic edit on preview completion: viewing a
project remains clean. Undo/Redo restore both the connection and its boundary,
and Redo uses the accepted boundary even if the preview cache was cleared.
Breaking boundary changes still require explicit graph re-selection; port IDs
for compatible renames remain stable. `connectionBoundaryCommands.test.ts`
covers input/output creation and rewiring for latest/published targets, cache
resets, and command history. It also verifies wires between two external
Subgraphs, restoration of displaced wires including midpoints, isolated
boundary snapshots, and rejection of type changes or rename collisions.
The browser regression adds a Graph Input in B, saves B, connects it from A,
verifies Undo/Redo, switches tabs while the preview
is delayed, and closes/reopens A from saved storage without losing the wire.
`node-editor-lifecycle.spec.ts` also verifies that retired preview responses
cannot contaminate the next project after a tab switch. Its workspace bootstrap
authenticates when the proxy UI gate is enabled, so the same check works on both
the authenticated local tunnel and CI fixtures.

`subgraph-output-pruning.spec.ts` opens a project with two connected Subgraph instances
sharing a child graph and a third caller with no consumed outputs. It enables
**Skip unused outputs** on the first connected instance, verifies its enabled-only
canvas-body status beneath the graph selector, help text and Undo/Redo, and saves
into mocked workflow storage. A fresh browser
context reloads that saved file (not the original editor's local snapshot), then
runs the graph with the Browser executor and checks requested/excluded output
values alongside the unchanged full-execution instance. It follows the optimized
caller into its own child invocation, navigates explicitly to the full caller's
history, and verifies that the skipped caller shows no current child execution
while historical navigation remains available. Recording persistence
is disabled for this fixture, and unexpected mutation requests are blocked.
It does not require managed-storage mutation opt-in or real model calls.

`subgraph-node-executor-pruning.spec.ts` complements that Browser-only coverage
by selecting **Node** and observing the real hosted executor WebSocket connection
(`/ws/executor/internal` on the Docker dev target).
Its two callers share the same child graph, but only the opted-in caller may
omit the unused branch's node events; the full caller must still run it. The
fixture mocks project loading, disables recording persistence, blocks unexpected
HTTP mutations, and uses only local Text nodes. It does not mock execution or
make model calls. It verifies two child node starts for the optimized caller and
four for the full caller, not merely the caller-facing excluded output. Browser
success or a local Node unit test is not evidence that
the deployed backend image's hosted executor contains the changed engine.

`packages/app-executor/bin/executor.outputSelection.test.mts` separately starts
the actual app-executor host in an isolated local process and sends real
`set-dynamic-data` and `run` WebSocket messages. On the same socket and project ID,
with the editor cache enabled, toggling the setting off/on/off must start 8/5/8
nodes, preserve the shared prerequisite once, and omit the unused branch's
lifecycle events only in the selected run. Run it with
`yarn workspace @valerypopoff/rivet-app-executor test`. This catches upload/cache
regressions but still does not prove freshness of an existing Docker image.

For published/latest HTTP execution and recording persistence, run
`yarn workspace @valerypopoff/rivet-studio-server-api test:async-managed`
after building Core and Node. For loops, processor reuse, and the CLI path, also
run Node's `outputSelectionRepeatedCalls.test.ts` and `yarn test:cli`.

Run against a verified current-source hosted app and, for the Node scenario, a
verified current executor image. The Docker dev web is source-mounted, but its
executor is an image-built snapshot: incremental host Core/Node builds do not
refresh that container. Refresh the intended executor before claiming hosted
Node parity; rebuilding or recreating an unrelated stack is not a prerequisite:

```powershell
$env:PLAYWRIGHT_HEADLESS='1'
$env:PLAYWRIGHT_SLOW_MO='0'
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8081' # Use the verified app's port.
yarn studio-server:ui:observe subgraph-output-pruning.spec.ts
yarn studio-server:ui:observe subgraph-node-executor-pruning.spec.ts
yarn studio-server:ui:observe subgraph-prompt-cancellation.spec.ts
```

The app's `executionSelectors.test.ts` also covers mixed full/pruned child
invocations: a skipped node has no current output/status, while deliberately
selected historical runs remain available. `authoringSemantics.test.ts` verifies
the graph-builder catalog's independently authored, default-off boolean setting.
`subgraphExecutionNavigation.test.ts` feeds real Core events through the
production snapshot reducer and navigation selectors, including nested skipped
callers, delayed child starts, selected parent process pages, and historical runs.
Build Core before running authoring tests, since they consume its package exports.
See [Core Engine](../CORE-ENGINE.md) and [Execution Data Flow](../EXECUTION-DATA-FLOW.md)
for selection semantics and runtime regression coverage; this browser check does
not substitute for scheduler tests.

`subgraph-prompt-cancellation.spec.ts` uses mocked workflow storage and the
Browser executor to run a selected child whose User Input loses a race, followed
by a still-running second prompt. It verifies that only the current question is
shown, answering completes the graph, unused output stays excluded, and Stop
clears the pending-question button. The fixture uses only built-in nodes and a
short local Delay, with no external model calls or real workflow writes.

## Local service debugging

The supported local stack is `yarn studio-server:dev`, using PostgreSQL and
MinIO.
Use the managed container stack for normal development and full hosted browser
checks. Component-level Vite/API/executor commands are debugging tools; they
still require the managed deployment configuration and do not initialize local
file or SQLite stores.

The executor receives runtime settings through the authenticated loopback
endpoint. Keep the existing trusted-proxy and UI authentication boundaries;
browser code must never receive the shared key or internal proxy-auth header.

## Recording storage

PostgreSQL owns the search index. Replay artifacts live in object storage.
Keep capture separate from the request's foreground result and respect
[durability and recovery](recording-durability.md) when changing queues,
retention or replay codecs. See [recording search](recording-search-performance.md)
for the relevant performance checks.

The `Run recordings` modal can also filter a workflow's runs by recorded request input. It includes both workflow endpoint runs and Rivet web-app button action graph runs. The workflow dropdown shows each workflow's saved recording count as a neutral badge so developers can pick busy histories quickly without implying publish status. Use the `Input JSON path` control with a path such as `$.foo`, an operator such as `==`, and a value such as `bar`. The API evaluates `$` against the root graph input value stored in the recording's `inputs.input.value` event. For workflow endpoint runs, that value is the HTTP request body. For web-app action runs with an `input` graph port, that value is the UI state mapped to that port; if the action target graph uses other input port names instead, `$` falls back to an object of all captured graph input values keyed by port name. Each run row shows the stored `endpointNameAtExecution` value, which is historical metadata from the time the route ran rather than the workflow's current endpoint name. Workflow endpoint runs store the endpoint slug; web-app action runs store the app route path, such as `/apps/my-tool` or `/apps-latest/my-tool`. For `contains`, when the filter value parses as a string, the resolved left operand is treated as full text too; strings are searched as-is, and objects/arrays are searched recursively across object keys and primitive values without JSON escaping, so `$ contains 'request_id'` searches the whole recorded input object and `$.foo contains 'foobar'` can match text nested inside an object at `foo`. Missing paths match `not_exists`, do not match `exists`, and resolve to actual `undefined` for the other operators; the filter value literal `undefined` also parses as `undefined`. Ordering comparisons with `undefined` do not match.

Input filtering never changes recording storage or creates a durable second index. Both backends use `filterRecordingInputWindows`: a response can consume several newest-first keyset windows under one 150 ms budget, including metadata I/O. Windows grow from at least 24 to at most 256 candidates, with a roughly 4,096-candidate response safety cap and an event-loop yield between windows. Only the first request probes the newest artifact by itself; a nearby match returns promptly with already-ready ordered results. Continuations fill their page instead of returning one matching recording or one sparse metadata window per HTTP request. After the budget expires, no additional speculative reads start, but already-ready ordered decisions can be consumed. If metadata I/O or scheduling exhausts the budget before any admission, one candidate must still finish to advance the cursor. A slow candidate is never skipped.

Normal page completion carries an internal cancellation reason distinct from errors/client cancellation. The extracted-input cache cancels queued work immediately, but already-admitted work gets at most 250 ms to finish or acquire a consumer from the next request. These abandoned loads still occupy the original cold-load slots; the grace period cannot increase concurrency. Explicit cancellation/error paths receive no grace. New consumers cancel the expiration timer, shared loads retain independent interests, and every consumer receives its own extracted-input object. Invalidation/reset detaches the current load identity: existing consumers may finish their captured read, but later consumers start a fresh read and old completion cannot repopulate or overwrite the cache. Detached reads still cancel when their last consumer leaves; no per-key generation registry is needed.

Cold-load admission also uses a 256 MiB aggregate **estimate** derived from stored compressed/uncompressed sizes and a conservative allocation multiplier, before reading bytes. The eight-operation cap remains in force and FIFO waiters cannot be overtaken. One artifact larger than the estimate budget runs alone rather than starving. This is not an absolute RSS limit: inaccurate metadata, decompression expansion, and the size of one recording can exceed it. Worker input copies are deferred until dispatch. Unexpected worker failures reject the active job and replace workers with bounded backoff; repeated startup failures briefly reject searches with a retryable error instead of permanently parsing on the API thread. Source-mode tests retain their explicit inline path; compiled-worker tests exercise actual production worker recovery, gzip failures, and cancellation.

The filter extracts only the captured start input. That CPU-intensive JSON work happens in a bounded worker pool in compiled API builds, and each process caps the complete cold read-and-extract operation at eight at a time. A cancelled active parse keeps its worker slot reserved until termination completes, so a cancellation burst cannot temporarily over-provision parsing workers. The process-local cache retains only the serialized extracted input—not the source artifact—so a large trace does not disqualify a small request body from caching. Completed entries use bounded least-recently-used retention and expire lazily on access; cache insertion never walks the full retained history. The cache is populated only by actual input searches, so ordinary recording persistence never schedules full-recording JSON parsing. Request cancellation reaches filesystem and S3 reads, pending cache loads, and queued extraction work; malformed artifacts are not cached and unexpected storage failures fail the request rather than becoming false non-matches.

The managed API reads the stored bytes and transfers an owned buffer to that bounded worker. The worker performs gzip decompression, UTF-8 decoding, JSON parsing, and input extraction. This preserves the format and all JSONPath behavior while preventing a large recording from expanding into a decoded JavaScript string on the API event loop. A third-party managed blob store may still implement the older text-only interface during a rolling upgrade; its compatibility fallback remains correct but cannot avoid that text allocation. Do not add a regex or substring “streaming JSON” extractor: strings, escaped Unicode, and late recording string tables make it unsafe. A tokenizing extractor would need independent behavioral and memory benchmarks before replacing the simpler complete-artifact worker path.

Input-filtered pagination uses an opaque `nextInputAfter` continuation bound to the workflow, status filter, input predicate, timestamp, and recording ID. Managed PostgreSQL seeks with the composite `(created_at, recording_id)` cursor boundary, so concurrent inserts/deletes and deep histories do not make a continuation scan an ever-growing `OFFSET`. In managed storage, the token retains PostgreSQL's exact UTC timestamp text rather than a JavaScript `Date`, so microsecond `NOW()` values remain safe keyset boundaries. `nextInputCursor` remains a legacy fallback for older clients; if a request includes both cursors, the opaque keyset cursor wins so the request cannot skip a page. A response can be non-exhaustive, including a scan window with no matches: `totalRunsExact: false` and `hasMore: true` tell the dashboard to continue in the background and append later matches. The visible list is virtualized, preserves measurements for already-rendered rows when older matches append, and does not create a DOM card for every matched recording. The dashboard shows searching/completed/stopped status and exposes `Stop search`. Opening a recording hides the modal without resetting it, and the left panel shows a compact `Found: N` badge on the `Run recordings` row until the user explicitly clicks the modal close button. The explicit close path, filter clear/hide path, and stop button abort in-flight recordings requests; simple hide-for-replay keeps the current modal state available for reopening.

The opaque continuation also carries the already-consumed numeric cursor solely for an older client that loses its opaque token mid-search; the opaque composite boundary remains authoritative whenever both are present. Do not derive a numeric cursor from the count of matching rows or from reads merely started: it must advance only through candidates consumed in newest-first order.

To evaluate a recording-input performance change, build the API and run `recording-input:benchmark` with `recent`, `dense`, `sparse`, and `absent` scenarios. It uses a retained offline SQLite fixture schema/query, loopback HTTP pagination, real gzip files with alternating compressibility, production deadlines, and compiled workers. Reports compare single-window and multi-window pagination, async parent-decode and worker-decode paths, cold/warm caches, and two simultaneous cold searches. `--read-latency-ms` delays storage, while `--http-latency-ms` models per-request client latency; neither changes production configuration. First-full-page timing counts accumulated visible results, not the size of one response. Worker queue timing includes waiting before dispatch. Search RSS is sampled, not an exact allocation bound. Independently spawned extraction trials compare full parsing with a benchmark-only tokenizing candidate and report OS peak RSS. The measured tokenizer saves some large-artifact memory but is substantially slower, so production retains native full parsing. Late string tables require reading the whole document, not necessarily retaining it all; they are not by themselves a reason to reject tokenization. See [recording search performance](recording-search-performance.md) for measurements and remaining limitations. PostgreSQL execution plans still require `EXPLAIN (ANALYZE, BUFFERS)` on a representative managed instance; the retained SQLite regression only characterizes legacy-format queries, including failed-only filtering; it is not live-backend qualification.

The separate `Run statistics` modal uses the PostgreSQL metadata index only, so large replay bundles do not delay timing analysis. It defaults to successful published runs for the preceding seven days and can switch endpoint/web-app action targets with the left-aligned header control, set a 24-hour/7-day/30-day/90-day/custom period, and choose Published, Latest, or Both. A full-width target dropdown sits before the period and version filters and becomes searchable for longer endpoint or web-app action lists; there is no separate target sidebar. It shows the all-run `Run outcomes` counts and percentages first; those outcome rates are independent of duration analysis. A full-width divider and dedicated top spacing separate the following `Statistics` section, which defaults to successful runs and offers explicit include-failed/include-warning controls for median, P95, average, fastest, slowest, and the duration chart. `Chart grouping` keeps the compatible adaptive behavior in `Auto`, or groups non-empty chart buckets by UTC calendar day or Monday-starting ISO week. Metric cards are compact two-line value summaries for the selected period; the query and response intentionally contain no previous-period comparison payload, because period-wide change is inspected through the duration chart and a wider selected period. This avoids reading an unused second time window from the recording index. Chart series deliberately use blue for Median and violet for P95, reserving green/yellow/red for run outcomes. The modal uses the same dark overlay, surface, margins, header spacing, and body spacing contract as `Run recordings`. Duration means processor execution time, not HTTP transport, queueing, or background recording persistence. New rows retain the executed endpoint graph or web-app UI graph/component identity so renames do not merge action histories. Older path-only web-app rows, and malformed historical web-app rows without both stable UI graph and component IDs, are listed under `Legacy action`; historical rows without a leading-slash route remain endpoint runs. Target keys are opaque shared values, never delimiter-joined IDs. The API routes are `GET /api/workflows/run-statistics/targets` and `POST /api/workflows/run-statistics/query`; both are metadata-only reads.

The statistics UI keys the retained-target catalog only to the active surface, and keys timing responses to the active target, period, version, outcome, and chart-grouping controls. A slower or aborted earlier request must never render stale metrics, outcomes, or an old error under newer filters.

The target selector is a portaled modal control. Its menu must use the shared modal-menu stacking level so mouse activation remains visible above the modal surface as well as keyboard selection.

Recording playback state is project-scoped in upstream Rivet. The hosted editor bridge must attach a loaded recorder to the exact replay project id returned by the workspace open operation; writing the older `{ recorder, path }` shape loads the project but intentionally leaves `Play Recording` hidden. Switching to another project must not globally clear that owner-scoped state, and closing a replay tab prunes its cached recorder payload. Replay datasets are optional. A `404` from the replay-dataset artifact endpoint means that run has no captured dataset snapshot, and `HostedIOProvider` must continue opening the replay project with an empty dataset rather than treating that response as a project-load failure.

Keep Studio Server recording cleanup on the stable shared `loadedRecordingState` export and perform the project ownership comparison in the hosted application. Do not import an internal convenience atom such as `clearLoadedRecordingForProjectState` merely because it exists in the same monorepo: use the public host seam so Rivet editor refactors and Studio Server changes remain independently reviewable in one commit.

Cross-project Subgraph runs are attributed to the called project. Unlike a root recording, a child recorder begins with `graphStart` rather than `start`; `graphStart.inputs` contains the values mapped from caller ports to the target graph's Graph Input names. The shared extraction helper understands both formats for artifact tools and tests: a `prompt` input resolves at `$.prompt.requestId`, while an `input` port uses the root path `$.requestId`. This does not make child recordings input-search candidates: the modal filters roots only and unfolds their children without input predicates. Hosted editor child recordings depend on **Record local graph executions**; server endpoint child recordings depend on the server recording setting. Keep extraction covered with a real child processor recording, and browse ownership covered through the root-search and sub-run HTTP regressions.

The local recording setting also persists the parent editor run in both Browser and internal Node modes, including successful graphs with no LLM-profile events. Do not gate parent uploads on health evidence: that strands child recordings outside the initiating workflow's related-run scope. Preserve the parent/child correlation, disabled-recording behavior, and terminal socket capture checks. `local-editor-recordings.spec.ts` checks real Browser cross-project execution and the real internal Node executor while intercepting recording uploads so fixtures cannot mutate working data.

Recording finalization snapshots project/replay text and elapsed execution time before asynchronous dataset export; serialization errors also take the unavailable-evidence path rather than being silently swallowed. Browser and internal Node share abort-status policy: a successful Abort Graph remains succeeded, an unsuccessful abort marks an otherwise successful run suspicious, and cleanup never demotes an existing failure. Node parent status follows root terminal events, not a child's `graphError`: a Subgraph Error output can handle that child failure and complete the parent successfully. The recording bridge bounds capability/outcome requests to 10 seconds and uploads to 60 seconds. Cache only a confirmed capability or a definitive 404; authentication, throttling, malformed responses and timeouts retry on the next run. Do not automatically retry recording uploads, because a timed-out request may already have committed a recording. The browser regression covers successful early termination, handled child errors, and rejected uploads in both executors, including unchanged successful execution state after a persistence failure.

## Source of truth

- authored Studio Server source lives under `packages/studio-server-*`, `deploy/studio-server/`, `developer-docs/studio-server/`, and the namespaced GitHub workflows
- runtime/bootstrap code belongs under `packages/studio-server-bootstrap/`, not under deployment topology directories
- hosted editor patches that must survive production image builds should live under `packages/studio-server-web/overrides/`, `packages/studio-server-web/dashboard/`, or other tracked wrapper files
- the hosted web image builds upstream `packages/app` through `packages/studio-server-web/vite.config.ts`, not through upstream Rivet's app Vite config. When upstream app/core code imports browser-only virtual modules or browser runtime dependencies such as `nspell`, `dictionary-en`, `rivet-cspell-words`, or Zod's V4 API surface, mirror the required Vite plugin/dependency seam in the wrapper config and cover it in `packages/studio-server-web/tests/vite-aliases.test.ts`. The hosted bundle explicitly resolves bare `zod` imports to `zod/v4`, so upstream core schemas do not accidentally receive Zod's legacy default surface.
- Legacy Google Chat shares its API-key catalogs, types, and Generative AI stream through Core's `plugins/google/googleGenerativeAi.ts`. The importer-scoped hosted override still applies only to Core's legacy `ChatGoogleNode`: it overlays the two retained Gemini 1.5 models with their historical zero-cost entries and rejects Vertex credentials with the hosted-only error. LLM Chat V2 continues importing Core's facade and therefore keeps those models explicitly unpriced. The hosted Vite build runs `check:google-hosted-override`, verifies that the legacy node imports that adapter, verifies the wrapper's GenAI browser entry, and writes `artifacts/studio-server-web/google-browser-dependency-audit.json`; the leaf's reachable graph must not contain Vertex, Google-auth, or Node built-in modules, including Vite's browser-externalized virtual IDs. The redirect runs before Vite aliases so the legacy node cannot be resolved back to Core's Vertex-capable facade. Run `google-generative-ai.spec.ts` headlessly after changing this path; it covers real SDK-parsed partial/final text, function calls, a non-retryable error, retryable 429 recovery, and cancellation without provider egress.
- shared Rivet source lives in the owning `packages/app`, `packages/core`, `packages/node`, `packages/app-executor`, and `packages/evaluations` workspaces. Studio Server consumes those workspaces directly; hosted-only behavior belongs in the explicit host/provider/override seams, while behavior shared by every Rivet host belongs in the owning Rivet package
- generated build output should not be treated as authored source

## Internal ownership boundaries

When adding new code, keep the post-refactor ownership seams explicit instead of rebuilding large mixed-responsibility files:

- workflow-managed backend code goes under `packages/studio-server-api/src/routes/workflows/managed/`
  - `backend.ts` is the facade/composition root
  - DB retry/query helpers stay in `db.ts`
  - transaction sequencing stays in `transactions.ts`
  - row mapping stays in `mappers.ts`
- offline recording compatibility code stays under `packages/studio-server-api/src/routes/workflows/`
  - keep `recordings.ts` for explicit legacy-format operations
  - keep artifact IO in `recordings-artifacts.ts`
  - keep metadata normalization in `recordings-metadata.ts`
  - keep index/cleanup/delete maintenance in `recordings-maintenance.ts`
  - live queue/readiness state belongs in `recording-persistence.ts` and `recording-persistence-queue.ts`; do not import the offline file index into serving
- managed runtime-library orchestration goes under `packages/studio-server-api/src/runtime-libraries/managed/`
  - keep `backend.ts` as the facade
  - keep job persistence, SSE streaming, worker flow, process tracking, and replica cleanup in their focused modules
- `packages/studio-server-api/src/routes/workflows/storage-composition.ts` creates one owner for the managed workflow repositories
  - legacy file/SQLite readers belong in explicit offline import/recovery paths, never a serving fallback
- wrapper-owned app settings use `packages/studio-server-api/src/app-settings/settings-repository.ts`
  - add a domain descriptor for defaults, parsing, schema version/migrations, serialization, and any deliberate fail-closed recovery; do not add another request-path `readFileSync` cache
  - keep reusable primitive validation in `packages/studio-server-api/src/app-settings/schema.ts`; it is a Zod-backed helper layer, not a replacement for domain policy. Domain modules still own their exact fallback, partial-update, stored-value, secret-retention, and fail-closed behavior. Numeric helpers intentionally accept only numbers and numeric strings, never JavaScript-coercible booleans or objects.
  - initialize repositories before API startup and read runtime values through the domain's cached synchronous accessor
  - `captureAppSettingsSnapshot` captures execution-dependent settings domains at request entry, so request code must not bypass the repository and reread the database midway through a request. Control-only domains can declare `capturePerRequest: false`; live published concurrency uses this because its committed subscription updates the shared admission counter, without adding a settings read to graph requests.
  - serialize refreshes and writes on the repository operation queue. PostgreSQL notifications trigger refreshes and revision polling catches missed changes. An older read must never replace a newer committed snapshot
  - App Settings HTTP resources use `ETag` and `If-Match`; domain writers must merge scoped PATCH drafts into the repository's current value so independent tabs and concurrent browser sessions do not lose unrelated fields
  - initialize a missing row from the domain bootstrap value or defaults, using a conditional insert. If another replica inserts first, refresh from the winning row. Schema upgrades require explicit migrations
- dashboard controllers belong in `packages/studio-server-web/dashboard/`
  - editor startup/loading feedback belongs in the editor area, not the project tree. Keep the tree's own folder-loading/error states and editor-readiness interaction guards, but do not duplicate "Loading editor" above the rows, in their filename tooltips, or on sidebar action labels/tooltips. Save keeps its stable name while disabled before readiness. `hosted-dashboard-contracts.spec.ts` holds editor startup to check this boundary before and after readiness.
  - `useWorkflowLibraryController.ts`, `useRunRecordingsController.ts`, `useProjectSettingsActions.ts`, `useDashboardSidebar.ts`, and `useEditorBridgeEvents.ts` are composition/orchestration seams; tree fetching, selection/preview debounce, drag/drop, project/folder mutations, version actions, and retained recording-modal state stay in their focused hooks instead of returning to the workflow controller
  - `AppSettingsModal.tsx` stays a tab-composition shell; each settings domain owns its form hook under `packages/studio-server-web/dashboard/app-settings/`, and all forms use `useSettingsFormResource.ts` for revision-aware load/save/conflict handling. A tab save must send only its scoped draft and must not reset unsaved fields in another tab
  - keep the workflow-library header block at `37px` high without a bottom divider; the whole open-state header row is the collapse control with square hover corners and the sidebar icon before the `Rivet Studio Server` title; collapsed mode should be a persistent full-height `30px` rail button with a centered `>` chevron rather than a small header button, show the opened project's larger status dot in the former header slot only when its aggregate endpoint/web-app publication status is `Published` or `Unpublished changes`, keep the workflow tree mounted while folded, reveal the contents only after the reopen width animation completes, and keep resize behavior pointer-captured with a forgiving splitter hit target, no width transition while dragging, and fold/unfold thresholding at half the minimum sidebar width
  - single-clicking a project row should open it through the bridge as a preview tab; double-clicking, editing, running, saving, activating Remote Debugger on the active preview, or any unsafe replacement condition promotes that tab to persistent. For a not-yet-open workflow project, the dashboard should send the tree display title with `open-project`, and the iframe should call `RivetWorkspaceHost.startOpeningProjectTab(...)` before loading the file so Rivet owns the immediate tab/preloader UI. Finish that same tab with `finishOpeningProjectTab(...)` after `HostedIOProvider` returns the real snapshot, or cancel it on load/duplicate-id failure; never fake a temporary project snapshot or write upstream tab state directly. Preview replacement belongs in `usePreviewProjectLifecycle.ts` plus the serialized open handler in `useEditorCommandBridge.ts`, where the bridge can read Rivet's dirty/run/session state and close only clean known preview tabs through `RivetWorkspaceHost.closeProject(...)`. A single-click on an already-open persistent project should only activate that tab and should not close the current preview slot; the slot is replaced only when another not-yet-open project opens as preview. Keep the single-click preview debounce in `useWorkflowLibrarySelection.ts`, not per project row, so clicking a different row cancels any older pending preview open before it can reselect the previous project. When the active editor tab is the clean preview being replaced, use `replaceCurrent` through `RivetWorkspaceHost` instead of closing it first, so the dashboard does not blink back to a persistent tab while the next preview loads. When replacing an inactive preview, keep `DashboardPage.tsx`'s pending-open guard intact so intermediate active-project callbacks from closing the old preview do not briefly select the persistent project before the new preview opens. Pass `tabUi: { preview: true }` for preview opens/replaces and clear it with `setProjectTabUiState(..., { preview: false })` when promoting, so upstream Rivet owns the italic editor-tab rendering. Remote Debugger promotion should observe only Rivet's `external-debugger` executor-session target, not hosted internal executor reconnects. Project context-menu summaries do not switch editor tabs; row click/double-click owns open intent. Keep long project, graph and folder names wrapping in their rows. Tree project dots and the collapsed rail dot use aggregate publication status. The summary renders only published endpoint/app links, and `Save` appears only for the currently open dirty project. The summary layout and freshness rules are described below.
  - keep bottom panel actions in the mounted workflow-library panel. They start compact with `Run recordings` and an ellipsis; expanding shows `Run recordings`, `Run statistics`, `Published`, `Workflow events`, `Scheduled runs`, and `Settings`. The top-right cross shares the first row and collapses the list. Only keyboard activation transfers focus to the replacement toggle; pointer activation does not. Keep recording/schedule counts and modal lifetimes independent of this display state. The app-level `Settings` modal uses a left vertical tab rail, shows general runtime config, owns the Run recordings retention form and Runtime libraries administration, and owns the Node executor proxy form plus websocket URL override fields
  - App settings navigation uses four groups separated by the shared project-settings divider: `General`; `Endpoints`, `Web apps`, `Environment variables`; `Run recordings`, `Shell execution`, `Node executor proxy`, `Runtime libraries`, `OAuth`; `Rivet Server UI access`, `Storage`, `Docker`, `Deployment`, `CPU and RAM monitoring`. Local storage upgrade and online migration tabs are retired. Tab IDs remain stable when display labels change.
  - `deployment-status.spec.ts` verifies the settings tab labels, order and divider positions, including mouse access to the last tab in a 1280×720 viewport. Update label-based consumers in `workflow-library-layout.spec.ts` when renaming tabs, while preserving their stable IDs and conditional migration controls.
  - Settings navigation tabs use natural height, a 34px minimum and symmetric vertical padding, so wrapped labels such as `CPU and RAM monitoring` remain inside the selected background. The desktop navigation scrolls independently; narrow layouts retain the shared layout scroller. Keep the scoped tab selector stronger than the shared project-tab styles so lazy stylesheet order cannot restore a fixed height.
  - Project context menus own `WorkflowProjectSummary.tsx`: render the clicked project and keep the sidebar free of summary cards. A full-width status strip opens Settings through its body and cog, while its underlined reference count opens Changes in referenced projects directly. Keep these as separate native buttons, not nested interactive controls. The Settings button is anchored to the cog with an extended background hit area so its default activation point never overlaps the link. Tab navigates focused menu controls; the global sidebar Tab shortcut applies again outside the menu. `WorkflowPublicationStatusText` owns the shared wording and reference link in both surfaces; closing reference details from Project Settings preserves its edited drafts. The body shows the project name and compact API/APP route badges, plus Save only for the currently open dirty project. Use the existing route builders, copy helper and toast notifications; display same-origin paths without a leading slash, retain foreign hosts, and open APP links with `noopener noreferrer`. Keep fresh web-app reads tied to the requested path, catalog/immutable identity, saved revision and publication metadata. Retain live apps after draft-graph removal and exclude draft-only apps. Compute summary wording from raw own publication state and distinct changed references separately: "Unpublished changes", "Unpublished changes in N referenced projects", or "Unpublished changes here and in N referenced projects". Unavailable references do not count as confirmed edits, and unverified coverage stays visible. Contribution-only headers use green/yellow outlines; dual-status projects keep a secondary contribution line. Keep the full-summary cursor anchor, viewport clamping, scrolling and header resize observation. `workflow-library-layout.spec.ts` covers the status matrix, strip hit targets, routes, replacement/late-response rejection and geometry; `published-revision-history.spec.ts` covers fresh reference changes and both entry points to **Changes in referenced projects**. The Settings Endpoint tab retains its endpoint-only status and action scope even if an independent web app is published.
  - Project summary menus use a 274px width, capped by the viewport, with wrapping names/routes and vertical scrolling. The status strip uses the approved summary palette (#6ad775 / #fad478 with #2d3631 / #39352d bodies), independently of tree-marker colors. Its solid cog inherits black on filled strips and the matching green/yellow on contribution-only strips. Keep "in N referenced projects" together when it fits so the combined status wraps after "here and". `workflow-library-layout.spec.ts` checks width, palette, icon fill, wrapping and click behavior.
  - keep project-settings validation and labels in `projectSettingsForm.ts`
  - keep run-recordings modal shell logic in `RunRecordingsModal.tsx` and its focused UI slices in `RecordingWorkflowSelect.tsx` and `RecordingRunsTable.tsx`
  - Run statistics targets are a catalog of every retained endpoint or web-app action for the selected surface. Period, published/latest version, and outcome checkboxes apply only to the selected target's query; when they match no runs, preserve the target selection and state that result directly below the filters.
  - portal run-recordings dropdown menus that can open inside the scrollable modal body, such as the input-filter operator select, so option lists are not clipped by modal overflow
  - keep `RuntimeLibrariesSettingsTab.tsx` as the Settings composition surface, `useRuntimeLibrariesState.ts` as the public controller, and `runtimeLibrariesJobStream.ts` as the SSE/log-state helper layer
  - page/components should stay mostly render wiring
- dashboard/editor bridge wiring should stay explicit
  - `DashboardPage.tsx` is the composition root
  - `HostedEditorApp.tsx` mounts `RivetAppHost`, passes the hosted provider overrides from `hostedRivetProviders.ts`, captures the upstream `RivetWorkspaceHost` through `onWorkspaceHostReady`, and forwards upstream host callbacks for active project, open-project count, and save completion
  - `HostedEditorApp.tsx` also passes hosted UI policy through `RivetAppHost.ui`: `fileMenu.visibleItems` keeps the iframe File menu to `import_graph`, `export_graph`, `settings`, and `get_help`; `webApps.desktopPreview: false` hides the desktop-only `Run web app` preview action; and `keyboardShortcuts.saveProject: true` makes Rivet own iframe-focused `Ctrl+S` / `Cmd+S`. Keep these on upstream host policy seams instead of hiding DOM or aliasing command hooks
  - `useEditorCommandQueue.ts` validates and structured-clones commands before pre-ready buffering, while the shared `postMessageToEditor` helper does the same for every direct or flushed send. The clone snapshots queued data against later mutation and proves the payload is transferable before it reaches the browser boundary; validation errors should identify the command type without serializing the payload.
  - `useEditorBridgeEvents.ts` owns dashboard-side message listeners and cross-iframe save shortcut capture
  - `EditorMessageBridge.tsx` is the editor-side composition root after the workspace host handle is ready. `useEditorCommandBridge.ts` owns command origin checks, FIFO dispatch, and acknowledgements; implementations stay split across `editorProjectOpenCommands.ts`, `editorDetachedProjectCommands.ts`, and `editorProjectLifecycleCommands.ts`. Preview state belongs in `usePreviewProjectLifecycle.ts`, replay restoration in `useWorkflowRecordingBridge.ts`, and find/duplicate/pointer focus behavior in `useEditorBridgeInteractions.ts`; do not rebuild one effect that owns all four domains or move every command implementation back into the queue hook
  - preview bookkeeping may read upstream dirty/run atoms to decide whether a tab is replaceable, but it should not mutate dirty-state atoms; clean promotion/replacement and transient preview-tab UI state still go through `RivetWorkspaceHost` methods. Path-move commands must acknowledge completion back to the dashboard after open tabs, preview state, session caches, hosted revision paths, and externally persisted title/path metadata are retargeted, so a user cannot immediately reactivate an already-open moved project through a stale path and force an unnecessary reload. Use `RivetWorkspaceHost.updateProjectMetadata(...)` for path-only folder moves too, not only file-name/title renames.
  - project-tree compare should stay a bridge command: the dashboard may send `compare-open-project-with` for another workflow project, or for the active/open project's current published-version preview when the row is in `Unpublished changes`. If the right-click reference project itself is in `Unpublished changes`, the dashboard should ask whether to compare against its saved live file or current published snapshot before sending the bridge command. `EditorMessageBridge.tsx` should load only the reference `.rivet-project` contents before calling `RivetWorkspaceHost.startProjectCompare(...)` with optional side labels. Do not persist compare state, open a detached preview tab for the published-reference path, import the reference project's datasets into the active hosted dataset provider, or write upstream compare atoms directly.
  - comparison UI stays upstream: the canvas compare notice is below the node settings panel. Node config diffs start unwrapped with horizontal scrollbars in both panes; the modal-wide **Wrap lines** toggle updates existing read-only Monaco editors and recalculates their height. Closing and reopening the modal resets wrapping to off. `project-compare-mode.spec.ts` verifies panel overlap with hit testing and both wrap states against long field values.
- hosted provider wiring should stay explicit
  - import the app shell and CSS through `packages/app/src/host.tsx` and `packages/app/src/host.css`
  - pass `HostedIOProvider`, an injected `HostedDatasetProvider`, the hosted environment provider, and the hosted path-policy provider through `RivetAppHost.providers`
  - keep hosted environment lookup cached and deduplicated in `packages/studio-server-web/overrides/utils/tauri.ts`; warm node settings panel opens should not issue repeated `/api/config/env/*` requests, including for empty or disallowed env values
  - keep `HostedIOProvider` and Rivet's active dataset provider on the same import/export-capable dataset-provider instance so project file IO, dataset UI, and runtime hooks observe the same imported datasets
  - keep `HostedDatasetProvider` pruning old per-project IndexedDB dataset rows before importing a project payload, otherwise datasets removed from a project can reappear from stale browser app storage
  - declare packages imported by the hosted Rivet import graph directly in `packages/studio-server-web/package.json`; the workspace declares `idb` because hosted dataset/storage modules import it. Do not rely on a coincidental transitive dependency.
- hosted project context values are editor-owned app state, not `.rivet-project` file contents
  - Rivet stores them under `projectContext__"<projectId>"`, so hosted open/reopen persistence depends on stable `project.metadata.id` values
  - normal tab cleanup delegates to shared `releaseProjectContextState`, so `RivetWorkspaceHost.closeProject()` and `replaceCurrent()` retain stored context without any hosted `savedGraphs` replacement
  - actual dashboard workflow deletion forwards the confirmed project id to `workspace.deleteProjectContext(projectId)` and `clearHostedDatasetsForProject`; App resets live context and removes only `projectContext__"<projectId>"` through the shared `project` storage group, awaiting the recovery flush even for closed tabs. Do not manipulate editor context keys in wrapper code.
  - `HostedDatasetProvider` inherits project-scoped cleanup from `BrowserDatasetProvider`; its only specialization is atomic replacement on import. Do not reintroduce clear-then-import or require duplicated cleanup code in source-contract tests. `hosted-dataset-provider.test.ts` exercises the actual hosted adapter with IndexedDB, including shared dataset IDs across projects, inactive imports, stale selections, quota failure rollback, and cancellation after replacement deletes. The app's `BrowserDatasetProvider.test.ts` covers the shared implementation and schema migration.
- editor executor transport should prefer Rivet's upstream host/session seam
  - mount the editor through `RivetAppHost`
  - pass the hosted executor websocket through `executor.internalExecutorUrl`; it must come from runtime `/api/config`, defaulting to the current host's `/ws/executor/internal` unless App Settings has a saved websocket override
  - use `RivetAppHost.ui.fileMenu.visibleItems` for hosted File menu visibility and `RivetAppHost.ui.webApps.desktopPreview` for the hosted web-app preview capability; leave command execution in upstream Rivet
  - keep graph execution, upload, abort, pause/resume, and websocket message ownership in upstream Rivet hooks
  - do not alias `useExecutorSession`, `useRemoteDebugger`, `useGraphExecutor`, or `useRemoteExecutor`; upstream Rivet owns internal executor UI classification and debugger handoff for `executor.internalExecutorUrl`
  - stale wrapper transport override files were removed; do not reintroduce them unless the upstream seam no longer covers hosted behavior
- hosted opened-project hooks should preserve Rivet 2.0's split tab state
  - keep `projectsState.openedProjects` as lightweight tab metadata: project id, title, path, and opened graph
  - keep full in-memory project content in `openedProjectSnapshotsState`
  - prefer `RivetWorkspaceHost.openProjectSnapshot`, `replaceCurrent`, `closeProject`, `moveProjectPaths`, and `updateProjectMetadata` for the actual workspace transition or externally persisted title/path reconciliation
  - closing a tab must retain its `projectEditorStateByProjectIdState` navigation/viewport entry, finish tab/snapshot/context cleanup, and then await one grouped `project` storage flush; this keeps close -> immediate page reload -> reopen from losing the latest canvas position without durably resurrecting stale open-tab metadata, including when an inactive tab still has a pending debounced snapshot
  - close fallbacks read current tab metadata from the atom store. Compare the activation revision around a fallback load: if another selection superseded it, wait for that pending selection and finish only the requested tab's cleanup without trying additional replacements or clearing the new selection's execution state. If the closing tab remains active (reselected, or a newer selection failed), cancel the close and leave its live edits intact. A genuine IO failure still tries the next recoverable tab. Queued activation also rereads the requested tab's metadata before IO, so a move while queued cannot restore a stale save path; these cases are covered in `useLoadProject.test.tsx`
  - the last loaded project and graph remain cached after the final tab closes, but viewport snapshots and reload checkpoints require an open graph tab; reopening uses the retained editor entry instead of snapshotting an empty workspace's default canvas
  - wrapper atom reads are acceptable for hosted path lookup, duplicate-project-id checks, and stale-empty-tab cleanup, but do not reimplement tab close fallback, path rewrite transitions, or live project metadata patching in wrapper code when the workspace host exposes them
  - normalize persisted opened-project metadata by dropping missing entries, orphan metadata, duplicate project ids, and legacy full-project payloads before the tab strip reads it; when damaged duplicate entries share an id, prefer the entry that still has a file path
  - resolve tab titles through the wrapper helper so old projects or legacy persisted tab entries fall back to the project filename instead of rendering missing, `undefined`, or `null` labels
  - when the visible tab strip is empty, the next workflow open must reset opened-project metadata and snapshots instead of merging hidden stale entries from older sessions
  - run that stale-empty-tab cleanup after `RivetWorkspaceHost` opens the requested snapshot, not before async project loading, so upstream sync effects cannot re-add the previous hidden project while loading is in flight
  - after the tab strip remounts, do not let the previous pathless `projectState` re-add itself; the sync hook may register the current project only when its project id is already present in the visible opened-project id list or the current project is still file-backed by `loadedProject.path`
  - prune pathless opened-project metadata when there is neither an active current project nor an `openedProjectSnapshotsState` entry that can activate that tab
  - project loading must read the latest atom store at call time, and direct workflow opens should pass their freshly loaded snapshot into the workspace host instead of depending on a just-written atom value to be visible immediately
  - change the loaded path, tab registry and Evaluation owner synchronously with the target project; derived static-data hydration must not block or own activation. Otherwise the editor can temporarily pair the new project with the previous tab's path, and hydration completion can overwrite a path move that arrived during its await. The hook regression suite gates hydration to verify both the intermediate path and move preservation
  - for an already-open workflow, use `RivetWorkspaceHost.activateProject(projectId, { preferredGraphId })`: ordinary tree single/double clicks must not reload content, mark it clean, reset its viewport/resource target, or clear replay state. The active tab is a no-op unless an explicit graph target changes; inactive activation uses the same load path as editor-tab selection and preserves the saved baseline. Reserve `openProjectSnapshot`/`replaceCurrent` for newly loaded content and explicit `reloadFromDisk`. Preview promotion must update only tab UI state, never dirty flags
  - `project-tree-activation.spec.ts` uses mocked tree/load/save IO to check active double-click, A -> B -> A activation, dirty dots, unchanged node positions, no redundant server loads, save completion, and same-tab Node library preservation. It is included in `studio-server:ui:ci`; each tree activation waits for the editor's public `project-opened` acknowledgement, not just already-present CSS classes. Run it alongside `project-preview-mode.spec.ts` and `dashboard-save-button.spec.ts` when changing this boundary; never use production workflows as writable regression fixtures
  - recovery coverage also exercises same-origin windows, an opener-created duplicate inheriting session storage, independent reloads, quota errors, an IndexedDB transaction aborted after its `put` succeeds, malformed project content, and saved-server/recovery-revision mismatches. The duplicate must get its own writer and must ignore independent legacy navigation fragments. Use one browser context for window-collision checks; separate contexts cannot prove isolation
  - `workspaceRecovery.test.ts` and `hybridStorage.test.ts` cover exact read-back acknowledgement, interrupted legacy imports with retained originals, malformed authorities, unavailable session storage, edits during flush, retry and backend reconfiguration. Injected storage test doubles must actually implement read-after-write; a no-op `setItem` is intentionally not a successful recovery. `deserialize-worker.test.ts` covers worker cancellation/replacement and the configurable hosted overall deadline, including expiration before deferred dataset import
  - Hydration guards are checked before replacing a group and after every asynchronous startup boundary. Storage regression tests delay an old backend read past replacement, cancel a failing read, and verify corrupt primitive records do not erase the current authority. The browser suite also forces only the session reload-reference write to fail: Retry must stay enabled without another edit, the unload warning must remain truthful, and a successful retry/reload must restore the unsaved workspace
  - Recovery regression tests also cover retryable checkpoint/reference reads, a late read failing after a new checkpoint commits, overlapping recovery choices, provider replacement during selection, frozen selection of active writers, and memory-only fallback. Durable test providers must explicitly model persistence across document recreation instead of assuming `MemoryAsyncStorage` survives reload. The browser suite disables IndexedDB to verify the memory-only warning, unload protection and truthful server-save result; blocked session-reference reads and session-storage access must expose recovery controls without mounting a clean empty editor. Checkpoint keys use the existing cryptographic Nano ID generator rather than requiring the browser's optional `crypto.randomUUID` helper; the browser regression disables that helper and verifies bootstrap, edits and reload. Finish edits before browser verification or use a fixed production preview: changing React provider modules mid-run can split context identities through Vite hot reload and invalidate the test
  - `useInitializeWorkspace.test.tsx` tests the actual bootstrap hook without mounting the whole editor. It covers callback-only host rerenders (no rehydration), current error delivery, backend replacement, unmount during IO, and synchronous/asynchronous notification failures. Changes to error callbacks must not restart storage initialization or overwrite live edits with an older checkpoint
  - The default dataset adapter still requires IndexedDB; memory-only recovery is not a promise that every editor subsystem works without browser storage. Missing IndexedDB must reject opening with an actionable enable-storage/retry message, leave the prior project selected, and allow retry when storage becomes available. For a failed first open, assert the dashboard's error notice: the empty editor iframe may be hidden. The browser memory-only test verifies that rejection, restores dataset storage, and then checks that the already-selected volatile recovery adapter still cannot claim reload protection even after a successful server save
  - no synchronous navigation-only session checkpoint may override recovered content. Persist project-scoped view state with the complete workspace envelope, checkpoint on hidden visibility while the page remains alive, and treat unload-time asynchronous writes as best effort. Native/custom IO providers retain optional signal/deferred-commit interfaces; a non-abortable provider's late result must be rejected by the activation guard
  - custom download-only IO providers may declare `projectSaveConfirmation: 'download-only'`. Returning a download filename must not clear the dirty baseline or emit `onProjectSaved`; the browser cannot certify the actual downloaded file. Ordinary providers keep the successful-storage-write contract. The public save hook regression suite covers both paths
  - `TauriIOProvider.test.ts` runs the real native API adapter through an in-memory IPC stub (no OS dialogs or production files), covering deferred/guarded dataset import, cancelled reads and rejected native writes. Combined with custom-provider activation tests, this protects interface compatibility; it is not an interactive packaged-desktop smoke test
  - if direct workflow activation fails, rely on the workspace host's boolean result and avoid posting `project-opened` to the dashboard
  - `useLoadProject` in both app and hosted mode uses the store-scoped `runLatestProjectActivation` coordinator: preparation is cancellable and deadline-bound, never a lock that blocks a newer selection. Serialize only derived cache operations per provider; do not acknowledge superseded selections or bypass the coordinator for an active editor-tab click. After IO, recheck tab/path and immutable project identity, reread its current snapshot, and preserve deliberately absent static data. `useLoadProject.test.tsx` covers delayed cancellation, close/move races, picker reopens, reused paths, latest snapshots and live-graph preservation; `projectActivationCoordinator.test.ts` covers nonblocking supersession, deadlines and failed-operation recovery. The tree activation browser test also exercises slow tab recovery after reload, identity rejection and successful retry
  - when fixing tab close/switch behavior, update shared workspace hooks and explicit host policy rather than restoring wrapper overrides or storing full project objects in `projectsState.openedProjects`
  - use `providers.openedProjectSync` for hosted explicit-tab/title/cache policy; do not override `useSyncCurrentStateIntoOpenedProjects`. The shared hook owns legacy recovery and delegates dirty state to `useSyncProjectDirtyState`, preserving dirty recovered tabs when their saved baseline is absent
  - carry forward upstream's per-project executor metadata in hosted opened-project overrides: the active tab must write `OpenedProjectInfo.executorMode`, and `useLoadProject` must pass `projectInfo.executorMode` back into `workspaceTransitions.loadProject(...)` so Browser, Node, and Remote Debugger choices are restored when switching tabs
- wrapper module overrides should stay scoped to upstream app importers
  - `packages/studio-server-web/vite.config.ts` resolves override files only when the importer is under `packages/app/src`
  - do not restore `savedGraphs` or `state/settings` replacements: use `workspace.deleteProjectContext()` for confirmed local context deletion and `ui.debuggerConnection` for live debugger defaults/normalization. The shared editor owns preference storage and normal tab-close retention.
  - hosted `ui.checkForUpdates: false` gates the shared updater even for forced checks; desktop omission preserves the native update flow. Do not restore the obsolete updater hook or update-modal atom.
  - do not put wrapper-owned transport overrides back into `packages/studio-server-web/vite-aliases.ts`
  - do not alias `useSaveProject`, `useMenuCommands`, or `useWindowsHotkeysFix`; upstream `RivetAppHost.ui.keyboardShortcuts.saveProject`, `RivetWorkspaceHost.saveCurrentProject()`, `RivetAppHost.onProjectSaved`, and `RivetAppHost.ui.fileMenu.visibleItems` own the save/menu seam. The wrapper sends `save-project` only when focus is outside the iframe and reconciles saved title/path metadata through `RivetWorkspaceHost.updateProjectMetadata()` after successful saves
  - keep dashboard-focused `Ctrl+S` / `Cmd+S` narrow: prevent browser Save Page behavior, consume repeat keydowns without sending another bridge command, and let `useEditorCommandBridge` call `RivetWorkspaceHost.saveCurrentProject()`. Keep shortcut-originated saves and explicit dashboard-button saves as separate zero-argument callbacks: only the shortcut callback adds `source: "shortcut"`, and the button's DOM handler must consume its event before invoking the source-free callback. Do not pass a semantic callback with optional payload arguments directly to a React event prop, because the runtime event can otherwise leak into `postMessage`. Preview promotion must be driven by `RivetAppHost.onProjectSaved`, not by save invocation, so cancelled or failed saves stay previews
  - do not mutate `projectState`, `graphState`, `projectDataState`, or `openedProjectSnapshotsState` from save-completion callbacks. Upstream Rivet marks the saved snapshot clean inside its save transition, and post-save wrapper mutations to active project content can make the editor-owned unsaved-changes dot compare against the wrong digest.
  - if a future wrapper-owned save path bypasses Rivet's save command, call `RivetWorkspaceHost.updateProjectMetadata(..., { persistedExternally: true })` for externally persisted title/description updates, or `markCurrentProjectClean()` / `markProjectClean()` for clean-baseline-only reconciliation after the backend save succeeds; never import or mutate `savedProjectContentDigestsState`, `projectUnsavedChangesState`, or `projectDataUnsavedChangesState` from wrapper code
  - do not reintroduce wrapper copies of `TauriProjectReferenceLoader`, `io/datasets`, `io/TauriIOProvider`, or `utils/globals/ioProvider`; hosted relative-project reads belong in the path policy provider, and hosted project/dataset persistence belongs in `RivetAppHost.providers` plus `HostedIOProvider`
  - keep `deploy/studio-server/scripts/update-check.sh` aligned with that boundary: it should check the upstream provider seams, not treat provider-backed upstream modules as wrapper aliases
  - keep bare-package shims such as `@tauri-apps/api/*` separate from relative Rivet module overrides
  - do not keep stale component copies such as `OverlayTabs` in the wrapper; the current Rivet 2 workspace tab row is upstream-owned, and observer coverage should follow its accessible `Workspace navigation` buttons
- API workflow execution should resolve `@valerypopoff/rivet2-node` through its declared workspace dependency
  - keep the package-name import as the stable seam
  - build owning Rivet workspaces before API checks when their exports are generated
  - do not add direct API imports from another package's `src` tree
- API-local warm caches are derived accelerators only
  - use `lru-cache` for generic access-order and byte-budget eviction in managed execution and managed Code/Expression compilation/require caches
  - keep domain ownership of workflow-to-key reverse indexes, byte measurements, oversized-entry rejection, cross-replica invalidation, release-snapshot invalidation, and Node `require.cache` clearing; do not spread the library into filesystem freshness caches
- Kubernetes template reuse should stay shallow
  - use `_env.tpl` and `_pod.tpl` for genuinely repeated backend/execution blocks
  - keep `proxy` and `web` explicit unless extraction clearly improves readability

## Safe verification workflow

For node-settings changes, preserve project/graph/node/field ownership rather
than using a node ID as global identity. Workspace replacement paths must
advance `nodeEditorSessionRevisionState` before replacing content; authoritative
file reloads also advance `nodeEditorContentRevisionState` for the project.
Do not put ordinary node edits in either generation counter. New asynchronous
node-editor controls should use `NodeEditorSessionContext` and check the session
after awaits, before mutations, notifications or markers. Retired work cannot
become current again when the user returns to the same tab. Code/string/metadata
field commits are synchronous; debounce expensive derived work, not canonical data.
Generic non-node string controls may still explicitly request debouncing.
`NodeChanged` accepts an optional third comparison baseline. Field helpers that
patch a live node must pass that live baseline, so an immediate edit back to a
rendered value is not mistaken for an unchanged stale field.

Regression coverage:

- `NodeEditorSessionContext.test.tsx` exercises real Jotai/React ownership,
  StrictMode cleanup, batched A → B → A, replacement/deletion/read-only guards,
  variants/library sources and consecutive edits/commands without a render.
  A round trip or close/reopen must create a fresh writable lifetime without
  reviving retained callbacks; StrictMode must not retire a still-mounted owner.
  A real Subgraph editor holds its version request across renewal: fresh controls
  release loading, the retired request cannot publish reference/node changes,
  and a fresh version selection still succeeds.
- `nodeLibrary.test.ts` checks atomic library commits, consecutive source edits,
  preservation of live graph overlays and project metadata, and rejection of
  retired/read-only owners. It also checks failure before commit and ensures
  stale graph snapshots cannot resurrect explicitly deleted wires. Use
  `updateNodeLibraryState` for library mutations;
  do not reconstruct a project from a component render snapshot. Source edits
  must target a prefab ID, and canvas patches must merge against their rendered
  baseline instead of overwriting a newer source wholesale.
- `nodeEditorSession.test.ts` checks irrevocable retirement, sibling patches and
  cancellation that clears optional metadata explicitly. The partial edit-node
  command treats an omitted field as "keep", so clearing must pass `undefined`.
- `codeEditorModelCache.test.ts` checks scoped models, source acknowledgement,
  partial drafts and attached-model eviction protection.
- `node-editor-ownership.spec.ts` uses isolated mocked API fixtures with cloned
  graph/node IDs for Object, current/legacy Code and Prompt nodes, both focused
  and unfocused within each of four project scenarios, rather than repeating the
  entire workspace setup for each focus state. Distinct edit markers keep both
  paths independently observable. Fixtures use Rivet's canonical serializer, not
  hand-built version-specific YAML. It checks the visible settings, underlying node bodies, dirty
  indicators, immediate Save bytes, read-only variants and same-project activation.
  Object/Code library fixtures also exercise multiple sources, graph/library
  sources sharing IDs, cloned-project tab switching and exact saved source data.
  It includes immediate title/description commits and Escape-to-cancel metadata,
  with no false dirty flag when restoring a previously absent description.
  It also checks incomplete JSON-object drafts and formatting-equivalent source
  acknowledgements, including restored validation errors. Monaco draft assertions
  wait for both rendered text and validation before capturing the expected draft;
  an immediate DOM read after typing can capture the transient empty render on CI.
  Prompt coverage delays dictionary loading and overlaps spellchecks to prove a
  cancelled check cannot clear the newest markers; editing then clears both
  markers and status.
  Metadata uses canonical controlled values: do not recommit an internal form
  buffer on blur/confirmation. Keep global node controls non-shrinking in the
  scrolling panel so tall Code editors cannot overlap the variant selector. Run it with
  `PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe
node-editor-ownership.spec.ts` against a candidate app URL. The CI browser
  configuration includes it. Also run `project-tree-activation.spec.ts` and the
  affected recovery/save suites. Use a fixed build/preview for final browser
  checks so HMR cannot split the editor's session context during a test.
- `node-editor-lifecycle.spec.ts` adds held-save/newer-keystroke races, sibling
  toggles, immediate panel close, exact checkpoint/reload recovery, reused IDs
  across graphs, focused Monaco Undo/Redo, and an explicit same-ID disk reload.
  Its synthetic AI provider intentionally ignores abort. It checks late results
  after switching/deleting/editing, successful current-owner output, and cancel
  followed by retry while the old request is still pending. No provider egress
  or real credentials are used. The warm-cache eviction case reopens canonical
  node data after visiting more than twelve fields.
  A held Subgraph preview crosses a project switch, then recreates the control
  to verify that shared reference state was not contaminated; a normal version
  selection and exact Save are the positive control. Guard every referenced-
  project write, including menu refresh, before calling the node-change handler.
  Run `PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe
node-editor-ownership.spec.ts node-editor-lifecycle.spec.ts
project-tree-activation.spec.ts project-preview-mode.spec.ts dashboard-save-button.spec.ts`.
  Both node-editor suites are included in the CI browser configuration.
  The lifecycle suite also records input-to-next-frame p95/high-water and exact
  saved text on a 350-node synthetic graph, attaching `typing-frame-latency.json`
  to the Playwright report. These timings are measurements, not a brittle shared-CI
  performance threshold or a promise about production graphs/hardware. Inspect
  them when changing synchronous commits; never delay canonical text to optimize
  expensive derived validation/port analysis.

For Studio Server API changes:

1. `yarn workspace @valerypopoff/rivet-studio-server-api run test`
2. `yarn workspace @valerypopoff/rivet-studio-server-api run build`

## Verification

Start with the test for the affected workspace and the [CI matrix](../BUILD-AND-CI.md#develop-staging-and-main).
Use `yarn studio-server:build` to type-check the services and
`yarn studio-server:test` for the broader non-browser suite. For browser
changes run the [Playwright flow](#observable-playwright-flow). Check
[deployment tooling](ci-performance.md#deployment-only-changes) separately
when changing packaging, images or installation policy.

- If the full API suite fails with `ERR_MODULE_NOT_FOUND`, distinguish missing dependencies from missing compiled workspace exports. For missing packages, run `yarn install --immutable` and confirm the importing workspace declares the package directly. For missing `packages/{core,node,evaluations}/dist` exports or the executor bundle, run `yarn studio-server:build:dependencies`, then `yarn check:compiled-workspace-exports` before rerunning. Source-level tests can pass without these artifacts, while API subprocess tests require them. Do not run local API suites concurrently with workspace builds (including the Core rebuild inside `yarn test:style`): cleaning `dist` during a test can produce false module-load failures. CI uses isolated jobs and restores/verifies the artifacts before each consumer starts; do not rebuild silently or weaken checks to hide a broken artifact handoff.
- Core and Node share `packages/core/bundle.esbuild.cjs`, executed from each workspace's directory. Optional Core-only entrypoints (including `serialization`) must be included only when their source exists in that workspace. `packages/core/test/build/cjs.test.ts` runs the real builder against isolated workspaces with and without serialization and loads the generated CJS exports. Verify changes with both `yarn studio-server:build:dependencies` and `yarn check:compiled-workspace-exports`; a Core-only build does not exercise Node's invocation.
- Use `packages/studio-server-api/src/tests/helpers/managed-workflow-suite-harness.ts` for disposable PostgreSQL and MinIO. The harness owns the temporary roots, sets and restores the corresponding environment variables, and removes its roots on cleanup. Register cleanup before seeding projects. Its `suite.storage` and the async server share `helpers/workflow-storage.ts`. Pass recording filters in one query object. Publication setup reads a fresh project, draft and publication version for each write. Tests of stale reviews supply their own preconditions to the production command.
- Reserve local file roots for offline formats. Reset those roots before initializing in-memory settings, since resetting roots invalidates the settings cache. In `filesystem-recordings-root.test.ts`, await `flushWorkflowRecordingMaintenanceForTests()` before inspecting background repair or retention. Serving tests drain `recording-persistence.ts` separately.
- Multi-process fixtures use `allocateDistinctTestPorts` from `http-server-harness.ts` to reserve their complete loopback port set before releasing any socket. Independently binding and closing three ephemeral listeners can return the same port more than once; the supervisor correctly rejects such configurations. Bind failures reject promptly and release earlier reservations. This prevents reuse within one set, not an atomic socket handoff to child processes; an unrelated process can still claim a released port. Keep the supervisor's distinct-port and startup checks intact rather than hiding collisions with unbounded retries. Keep direct allocator coverage for reuse, real bindings and partial-allocation cleanup; do not recreate the retired local-upgrade runtime suite.
- Offline legacy-file transaction changes retain `filesystem-project-transactions.test.ts` recovery coverage. Live saves use the managed transaction/catalog tests and must preserve atomic project/dataset updates and cache invalidation.
- The canonical default API file list lives in `deploy/studio-server/scripts/api-test-files.mjs`. `yarn workspace @valerypopoff/rivet-studio-server-api run test` executes that complete manifest serially. CI uses `run-api-tests.mjs --shard-index N --shard-count 4` to divide the same sorted list across isolated runners while preserving `--test-concurrency=1` inside each shard. To run only specific files, use `yarn workspace @valerypopoff/rivet-studio-server-api run test:files -- src/tests/example.test.ts`.
- The API runner invokes the checked-in Yarn release through the current Node executable, without a shell or global/Corepack shim. App and API CLIs share the strict parser/selection in `scripts/ci/test-shard-options.mjs`; both reject unknown/repeated options, missing or non-integer values, invalid shard coordinates and empty selections, including in `--check` mode. Discovery covers nested `.test`/`.spec` files with `.ts`, `.mts`, `.cts` and `.tsx` suffixes: newly added tests must enter the manifest rather than silently escaping CI. `node --test scripts/ci/api-test-shards.test.mjs scripts/ci/app-test-shards.test.mjs` verifies exact-once coverage, discovery, both real Yarn CLI entrypoints, and a behavioral API shard invocation with a deliberately broken global Yarn on PATH.
- Use root `yarn test:app` for the complete local App suite: the runner explicitly discovers every supported test suffix and executes batches of at most 32 files, just like CI shards. `scripts/ci/app-test-shards.test.mjs` checks exact-once selection and bounded invocation for both modes. Calling the App workspace's bare `test` script relies on Node/tsx implicit discovery instead and does not guarantee the complete React hook/component and spec coverage.
- Persistence concurrency tests must keep real-time leases long enough to survive normal runner scheduling and database commits. Test short lease expiry in the clock-controlled health-state tests instead; a short wall-clock lease makes a two-call concurrency assertion nondeterministic without exercising a different production invariant.
- Workflow tree, publication, execution and recording behavior belong in the corresponding managed suites (`managed-catalog`, `managed-publication-history`, `managed-execution-service`, `managed-recordings`) and real PostgreSQL integration tests. Do not restore the deleted filesystem-serving suites. Exercise project moves through `/workflows/namespace/mutate` with a reviewed mutation. Direct catalog moves are for fixture setup.
- Put managed schema, folder-move SQL, and execution lookup query contracts in `managed-workflow-schema.test.ts`; put managed publication history, restore, star persistence, and save-target behavior in `managed-publication-history.test.ts`. Schema tests should import the exported SQL string, not read `schema.ts` as source text, so escaping regressions are tested against what the app actually sends to Postgres.
- The old broad `phase4-static-contract.test.ts` suite has been split. Put proxy, Docker image, CI image, and production launcher contracts in `proxy-image-contract.test.ts`; hosted editor wrapper/upstream seam guardrails in `hosted-editor-seams.test.ts`; and Helm/chart topology assertions in `kubernetes-contract.test.ts`.
- Keep `hosted-editor-seams.test.ts` focused on wrapper ownership. Recording activation, executor preservation, and tab-path cleanup are exercised by the web recording/command behavior tests. Save-shortcut classification and evaluation suppression are exercised by `editor-bridge-focus.test.ts` and `editor-bridge-contract.test.ts`; app hotkey tests cover editor repeat suppression, and `evaluation-save-shortcut.spec.ts` verifies dashboard and iframe ownership in the browser. The separate dashboard save listener retains a narrow source guard for repeat suppression and its required `shortcut` argument until hook-level coverage replaces it. That source is intentional: Evaluations uses it to suppress project saves.
- The hosted seam guard follows wrapper-owned integration points rather than obsolete implementation locations: dependency-light `entry.tsx` awaits `bootstrapApp.tsx`, which loads hosted CSS and React; `useOpenWorkflowProject` activates existing tabs through `RivetWorkspaceHost` instead of reading snapshots itself; `providers.projectActivation` supplies caching/executor policy to App's shared activation owner; and hosted tab synchronization delegates dirty-state observation to App's `useSyncProjectDirtyState`. It must not read the shared App hooks' implementation files or expand the upstream-source allowlist. App's `useLoadProject.test.tsx` owns behavioral coverage for cancellation, snapshot activation, saved baselines and conservative dirty state. Run the focused hosted seam test plus `yarn workspace @valerypopoff/rivet-app run test:files -- src/hooks/useLoadProject.test.tsx` after ownership refactors, then API shard 3/4 (`--shard-index 2 --shard-count 4`) before handoff. Root `yarn test:style` also executes the actual Studio Server style-policy CLI through `scripts/ci/studio-server-test-style.test.mjs`; use `yarn studio-server:verify:test-style` for the focused check and the independent Studio Server CI gate. Architectural guards supplement, rather than replace, behavioral editor and browser regressions.
- `yarn workspace @valerypopoff/rivet-studio-server-api run test` intentionally does not run Helm. Use `yarn studio-server:verify:kubernetes` for Kubernetes launcher tests, Helm-rendered chart contracts, and production overlay lint/template checks. The API suite runs with `--test-concurrency=1` because many API tests intentionally set process-wide `RIVET_*` roots before importing route modules; keep that serialization unless the affected tests are refactored to avoid global env mutation.
- Wrapper regressions built from upstream Rivet fixtures must derive fixture project and graph IDs from the parsed fixture instead of copying generated IDs into the test. For project-reference moves, cover a reused former hint path as well as the moved target: the wrapper must verify a hinted project's immutable ID before accepting it, then resolve the moved project by ID. When a fixture needs `Project.references`, set that field on the parsed project and serialize it with Rivet; do not rely on a version-specific YAML placeholder such as `references: []`.
- Keep full-screen node-output paging compact and in the header's top-left pager group. LLM Chat round history keeps its full truthful label there (for example, `Round 2 · Requested tools`) instead of becoming a second full-width control row. An ordinary multi-round LLM invocation uses its selected historical round directly; only nodes configured with `Run per item` use the split-output renderer. The `latest` terminal output and the newest retained round that led into a failure both show its process-level error, while the retained round keeps its own snapshot content. Never repeat that error or its red output surface on earlier historical rounds; the node can retain its overall failed execution status while the selected earlier snapshot is presented neutrally.
- A selected errored nested run owns the same red output surface even when its parent node remains in a different aggregate state—this includes Delegate Tool Call pages. For every inline multi-run node, the shared pager owns the sole thin neutral divider below its row; the selected body must not add a second, status-colored top border.
- Disabled-node dependency warnings are editor-only diagnostics. Derive them from effective nodes and definition-valid current-graph connections, following Core's first-valid-wire-per-input rule and its exported `canConsumeControlFlowExcludedInput` policy. A disabled node remains connected at runtime and produces control-flow exclusion rather than a missing wire; show the existing header warning on each enabled node that Core will therefore mark Not Ran. Do this for connected optional fallback ports too: a Graph Input's Default Value can fall back only when unconnected, not when its source is excluded. Do not alter graph execution, persistence, or automatic wiring.
- `yarn studio-server:verify:test-style` owns the test-suite style guardrails: root `yarn studio-server:test` must keep composing the non-browser repo-local gate, the canonical API manifest and `packages/studio-server-web` test command must each list every assigned test exactly once in sorted order, `verify:web-pure` must list every pure web test exactly once, retired or merged-away suites must not come back, `.only` tests are blocked, and wrapper tests/helpers must not assert upstream `packages/app/src` implementation paths beyond the approved `host.css` seam. The API runner and policy share recursive discovery of `.test`/`.spec` files with `.ts`, `.mts`, `.cts` and `.tsx` suffixes; all are scanned, and any API test whose basename starts with `kubernetes-` belongs to `verify:kubernetes`, including nested tests. Pure web `.test.ts` files and observable Playwright `.spec.ts` files remain top-level because their suite commands enumerate them explicitly. The API workspace must not add a separate `pretest` bootstrap. Run this guard immediately after adding a pure web test; the web package's explicit test list is not automatically sorted. `node --test scripts/ci/studio-server-test-style.test.mjs scripts/ci/api-test-shards.test.mjs` covers supported paths, upstream-source boundary rejection, the real policy CLI, discovery and shard invocation. Run root `test:style` before, not concurrently with, App/API runtime suites: its Graph Builder asset check rebuilds Core and temporarily replaces `dist`.
- Observable Playwright specs validate whichever app is currently running at `PLAYWRIGHT_BASE_URL`; that target can be an older rebuilt container or a published image. Do not read local `package.json` metadata from Playwright specs to assert deployed UI text. If version display is the behavior under test, assert that the live modal renders a version-shaped value, or explicitly run the spec against a freshly rebuilt local target.
- Tests that intentionally exercise negative paths should capture and assert expected `console.error` or `console.warn` output. A passing `yarn studio-server:test` should not print scary stack traces for failures that the test deliberately caused.
- Final-prune cleanup should not reintroduce a broad suite just to keep a helper alive. If a helper has no call sites after a split, delete the helper and let `yarn workspace @valerypopoff/rivet-studio-server-api run build` plus `yarn studio-server:verify:test-style` prove the manifest and type boundaries.
- `deploy/studio-server/scripts/update-check.sh` must list every active `createModuleOverrideAliases(...)` target. `yarn studio-server:verify:web-pure` checks that the scanner and Vite aliases stay aligned, and `yarn studio-server:verify:host-compatibility` executes the scanner from the monorepo root, so update both when adding or removing hosted overrides.
- Spellcheck build contracts execute the dictionary plugins from the real loaded Vite configuration, importing their generated browser modules and checking dictionary contents and optimizer exclusions. Keep those checks behavioral; implementation-text matches cannot prove emitted assets work. Provider subpaths use the effective aliases, not a regex over `vite.config.ts`.
- The API WebSocket test waiter rejects malformed frames, early close/error and deadline expiry with listener cleanup. `websocket-harness.test.ts` covers those failure paths and exact mock-timer deadlines without sockets or wall-clock sleeps. A parser error must reject the pending test, never escape its event callback or leave a waiter hanging.
  - Teardown must not remove unrelated listeners from a connecting socket: pending waiters still need to settle. The helper consumes expected termination errors even without a remaining caller error handler and removes its temporary listeners on close; regression fixtures cover both connecting and open sockets.
- Policy lookup/recheck and Evaluation metrics scheduler tests use controlled timers, with exact boundary assertions and asynchronous cycle completion. Check that claims continue during a held metrics read and that departed subscribers stop while remaining ones continue; a fixed sleep followed by a positive count can pass without proving those invariants. Keep real clocks for real PostgreSQL lease integration tests.
- App test shards use the same-commit compiled artifact via `RIVET_APP_TEST_DEPENDENCIES=prebuilt` in CI, with export validation before any test starts. Local `yarn test:app` still builds Core by default; invalid dependency modes fail rather than silently skipping prerequisites. Do not enable prebuilt mode merely to reuse unchecked local output.
  - Full local runs and CI shards execute explicitly discovered files in batches of at most 32, covering every supported TS/TSX/spec suffix exactly once. Do not mix implicit Node discovery with an additional React-only pass: the implicit suffix policy varies by runtime, and both full runs and growing shards need bounded Windows-safe invocations.
- Use the [chart and migration checks](#main-commands) for Helm and ownership changes.
- Exercise [offline transfer](vm-to-managed-migration.md) against disposable PostgreSQL and MinIO.

For hosted editor shell changes, keep `packages/studio-server-web/index.html` loading the same font families that Rivet styles reference. Rivet uses both `Roboto` and `Roboto Mono`; loading only the monospace family leaves several upstream panels on browser fallbacks.

For packages/studio-server-web changes:

1. `yarn workspace @valerypopoff/rivet-studio-server-web run build`
2. if the change adds or changes pure helper logic under `packages/studio-server-web/dashboard/` or `packages/studio-server-web/overrides/hooks/`, run `yarn studio-server:verify:web-pure`
3. if the change affects browser-visible behavior, run `PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0`, then `yarn studio-server:ui:observe`
4. if the Playwright coverage needs real workflow mutations in Storage-tab `Object storage` mode, set `PLAYWRIGHT_ALLOW_MANAGED_MUTATIONS=1` deliberately and keep cleanup explicit; prefer mocked API/browser tests for modal and controller coverage when storage mutation is not the point
5. verify editor save and shortcut changes against a build containing the local changes.

Source-host observer cases, including hosted Save As, require a Vite source server;
a static web build cannot serve their `/@fs` imports. Let dependency optimization
settle before collecting a result: changing optimized React modules during page
initialization can produce duplicate React instances. Pass `waitForFunction`
timeouts in its third argument (options), after the optional page-data argument;
otherwise the intended startup deadline is silently treated as page data.
For cases forwarding browser requests into an owned API fixture, drain routes
and close the browser context
before closing the fixture, including when an assertion or page initialization
fails. Otherwise teardown can replace the original failure with a connection reset
and interrupt cleanup of disposable services.

For workflow-library mutations that change on-disk project state:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click a project in the left panel and run `Duplicate`
4. for `unpublished`, confirm the new project appears in the same folder as `Name [unpublished] Copy.rivet-project` and that the current selection/editor tab did not change
5. for `published`, confirm duplication uses the published snapshot and names the duplicate `Name [published] Copy.rivet-project`
6. for `unpublished_changes`, confirm the chooser appears and both saved versions duplicate correctly, including the expected `Name [published] Copy.rivet-project` vs `Name [unpublished changes] Copy.rivet-project` naming
7. confirm duplication still leaves the current selection/editor tab unchanged

For workflow-library project creation behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click a folder in the left panel and run `New project`
4. enter a new project name when prompted
5. confirm the folder expands and the new project opens in the editor
6. confirm there is no inline `+` create-project button on folder rows anymore
7. try an existing name in the same folder and confirm the UI shows the API conflict instead of silently overwriting the file

For workflow-library folder creation behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. click `+ New folder` at the bottom of the workflow library
4. enter a folder name when prompted
5. confirm the new folder appears at the root level of the tree
6. try an existing root-level name and confirm the UI shows the API conflict instead of silently overwriting anything

For workflow-library folder rename behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click a folder in the left panel and run `Rename folder`
4. confirm the folder row turns into an inline edit field with the current name selected
5. press `Esc`, then repeat and click elsewhere, and confirm both paths cancel without renaming
6. enter a new folder name and press `Enter`
7. confirm the edit field closes immediately and the old folder name shows a preloader while the rename is saving
8. confirm the folder remains in the tree under the new name
9. if the folder was collapsed before pressing `Enter`, confirm it stays collapsed after the renamed row appears
10. if the folder contained projects that are open in the editor, confirm those tabs still point at the renamed paths and save correctly afterward
11. try renaming to an existing sibling folder name and confirm the preloader clears and the UI shows the API conflict without leaving a stale edit field open

For workflow-library folder deletion behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click an empty folder in the left panel and run `Delete folder`
4. confirm the UI asks for confirmation before deletion
5. confirm the folder disappears only after confirming
6. right-click a non-empty folder and confirm the `Delete folder` action is disabled
7. if you call the API directly for a non-empty folder, confirm it still rejects with `Only empty folders can be deleted`

For workflow-library drag/drop move behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. drag a project from one folder to another and confirm the tree updates after the drop
4. if that project is open in the editor, confirm saves still target the new path after the move
5. drag a folder into another folder and confirm all nested projects move with it
6. drag a project or folder back to the root area and confirm it is reparented to the root
7. try to drag a folder into itself or one of its descendants and confirm the move is rejected cleanly

For workflow-library upload behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click a folder in the left panel and run `Upload project`
4. choose a local `.rivet-project` file in the browser picker
5. note that some browsers may still show a generic picker instead of pre-filtering `.rivet-project`; selecting the wrong file type should fail cleanly without uploading anything
6. confirm the project appears in that folder
7. if the folder already contained that name, confirm the new file is saved as `Name 1`, `Name 2`, and so on
8. confirm the upload does not change the current selection, open a different tab, or expand folders automatically

For workflow-library download behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click a project in the left panel and run `Download`
4. for `unpublished`, confirm the browser downloads `Name [unpublished].rivet-project`
5. for `published`, confirm the browser downloads `Name [published].rivet-project`
6. for `unpublished_changes`, confirm the chooser appears and both saved versions download correctly
7. make unsaved editor changes and confirm downloads still reflect only the saved server-side versions
8. confirm the download flow does not change selection, open a different tab, or expand folders

For workflow-library project deletion behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click a project with no workflow endpoint publication and no published web apps in the left panel and run `Delete project`
4. confirm the context-menu action opens Project Settings on `Danger zone` and does not delete immediately
5. confirm the project is deleted only after clicking `Delete project` again inside Project Settings
6. right-click a project that has a published workflow endpoint, unpublished workflow changes, or published web apps and run `Delete project`
7. confirm Project Settings opens on `Endpoint`, the UI shows `To delete a project, unpublish its workflow endpoint and web apps first`, and deletion remains disabled in `Danger zone`
8. confirm the guarded delete action does not change selection, open a different tab, or delete anything directly from the context menu
9. close the modal and open Settings normally; confirm it starts on `Endpoint` rather than remembering the Delete shortcut's tab
10. confirm the context-menu action is enabled for published projects too (it only opens settings), and works with normal pointer clicks and keyboard activation; only the actual removal button in `Danger zone` is disabled by publication
11. delay publication details while opening an unpublished project's Delete shortcut: removal must remain disabled until review succeeds; switching tabs manually must not be undone when details arrive, and a freshly discovered publication must keep removal disabled

For workflow-library project rename entry behavior:

1. `yarn studio-server:dev`
2. validate the browser flow through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. right-click a project in the left panel and run `Rename project`
4. confirm the project row turns into an inline edit field with the current name selected
5. select the same project row again, press `F2`, and confirm it starts the same inline edit field
6. single-click an unopened project, immediately press `F2`, then wait longer than the preview-open delay; confirm the inline field remains focused rather than closing when the editor finishes opening
7. with an already-open selected project and focus on a non-editable editor-canvas surface, press `F2`; confirm the selected tree project enters the same inline rename mode
8. put focus in an editor text field and press `F2`; confirm the shortcut stays with that field and does not begin a tree rename
9. press `Esc`, then repeat and click elsewhere, and confirm both paths cancel without renaming
10. enter a new project name and press `Enter`
11. confirm the edit field closes immediately and the old project name shows a preloader while the rename is saving
12. for a published project, confirm the project remains `Published` and the saved `.rivet-project` still has its pre-rename `project.metadata.title`
13. if the project is already open, confirm the Rivet tab label, graph-list project header, Project Settings title, and other editor title surfaces change to the new tree name without closing or reloading the project
14. confirm the renamed row keeps the previous selection/open editor tab by following the returned `movedProjectPaths`
15. without clicking the renamed row again, press `F2` and confirm the still-selected project starts a second inline rename
16. with a menu or modal open, press plain `F2` in the sidebar and on the non-editable editor canvas; confirm neither begins a background project rename
17. press a modified or held/repeating `F2` and confirm it does not begin a rename
18. try renaming to an existing sibling project name and confirm the preloader clears and the UI shows the API conflict without leaving a stale edit field open
19. open Project Settings separately and confirm there is no modal-level rename button or title edit field
20. save the renamed project and confirm the saved `.rivet-project` title now aligns with the tree name; for a previously published project, confirm this real content edit becomes `Unpublished changes`

For hosted editor canvas restoration:

1. open a workflow project and pan or zoom its graph canvas to an unmistakable position
2. immediately reload the Rivet Studio Server page, without waiting for background persistence
3. confirm the same project and graph reopen at the exact saved canvas transform instead of recentering
4. switch to another graph, move its canvas, reload again, and confirm the last-open graph and its own project-scoped viewport are restored
5. open another project and confirm graph IDs or canvas positions from the first project do not leak into it
6. open Node library or a web app, reload while that resource editor remains open, and confirm the last graph reopens at its prior viewport rather than at the resource editor's canvas position
7. pan a graph, close its project tab, immediately reload the Studio Server page, reopen that project from the tree, and confirm the graph returns to the transform captured before Close

For hosted editor keyboard-node behavior:

1. `yarn studio-server:dev`
2. validate through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. open a workflow in the editor iframe and confirm the workflow-library row that opened it does not keep the visible browser focus outline
4. confirm the editor iframe receives keyboard focus after open without showing a visible white perimeter
5. click a node normally and confirm `Ctrl+C`, `Ctrl+X`, `Ctrl+V`, and `Ctrl+D` use the internal node clipboard/duplicate behavior
6. deliberately return focus to the workflow library, then confirm `Shift+click` multi-selection inside the editor reclaims iframe focus and still copies multiple nodes
7. deliberately return focus to the workflow library, then click blank canvas background and confirm `Ctrl+C` / `Ctrl+X` / `Ctrl+V` work again without an extra recovery click on a node
8. open and close an editor context menu or search UI, then confirm `Ctrl+C`, `Ctrl+X`, and `Ctrl+V` still work after returning to the canvas
9. deliberately return focus to the workflow library with a node still selected, then confirm `Ctrl+D` duplicates that node instead of opening the browser bookmark UI
10. deliberately return focus to the workflow library, then confirm `Ctrl+F` opens Rivet graph search instead of the browser find UI
11. focus the editor iframe/canvas, then confirm `Ctrl+F` still opens Rivet graph search and a physical `KeyF` find shortcut is also prevented from reaching browser find even when `event.key` is not `f`; with a Rivet search field already mounted, confirm the same shortcut focuses that field instead of closing overlays
12. confirm `Ctrl+S` works while focus is inside the workflow iframe on Windows/Linux, `Cmd+S` works on macOS, and dashboard-focused save produces one persistence request without browser Save Page UI
13. confirm `Ctrl+Shift+I` remains browser-owned for DevTools and does not open Rivet's graph import picker
14. confirm the browser can still type normally inside real text inputs and that copy/paste/duplicate/save/search shortcuts do not hijack active editor form fields

For slow hosted node settings panels:

1. open DevTools Network and filter for `/api/config/env/`
2. open the same node settings panel twice
3. a cold page may make one concurrent burst of env requests, but the warm open should not repeat them
4. repeated warm env requests usually mean `packages/studio-server-web/overrides/utils/tauri.ts` stopped caching empty env responses or stopped deduplicating pending requests
5. panel latency that is the same in small and large projects usually points to fixed hosted provider work, not `.rivet-project` YAML parsing or opened-project snapshot caching
6. after changing server env values, restart or recreate the app and reload the browser page because hosted env values are cached for the browser page session

For published-project save status behavior:

1. `yarn studio-server:dev`
2. validate through `http://localhost:8080` by default, or your configured `RIVET_PORT`
3. publish a workflow project
4. save it with no actual changes and confirm the sidebar stays `Published` without a brief `Unpublished changes` flicker
5. if you are in `managed` mode, also confirm the saved revision id does not change on that no-op save
6. then make a real saved change, save again, and confirm the sidebar updates to `Unpublished changes`

For workflow-tree stats performance:

1. `GET /api/workflows/tree` should not parse every managed project blob just to show graph/node counts; managed stats come from `workflow_revisions.stats_*`, with a one-time lazy blob read only for legacy revisions that have null stats
2. managed project metadata comes from PostgreSQL; old `*.wrapper-stats.json` files are legacy inputs, not live authority
3. project rename, move, and delete flows must move/remove the stats sidecar with the project, but generated stats sidecars should not block user operations the way publication settings or dataset sidecars do
4. after save, keep status validation separate from stats caching: a no-op save on a published project must stay `Published`, while a real saved change must become `Unpublished changes`

For routing, authentication and chart changes, follow the [Kubernetes guide](kubernetes.md) and
[release preflight](release.md#read-only-preflight).

For the current execution-plane split specifically:

1. keep the control plane conservative and scale the execution Deployment instead of the backend StatefulSet
2. keep the proxy Deployment redundant because every published endpoint call still crosses it
3. treat `execution` as the primary endpoint-throughput scale boundary and `proxy` as a separate ingress tier rather than a one-for-one partner
4. confirm `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}` and `${RIVET_PUBLISHED_APPS_BASE_PATH}` reach the execution-plane API while `${RIVET_LATEST_WORKFLOWS_BASE_PATH}` and `${RIVET_LATEST_APPS_BASE_PATH}` still reach the control-plane API
5. confirm `/api/*` and `POST /__rivet_auth` still reach the control-plane API
6. confirm `/internal/workflows/:endpointName` is not exposed through nginx and is only reachable inside the cluster
7. confirm runtime-library `Endpoint execution` readiness reflects execution-plane API replicas, not control-plane API replicas

## Validation boundaries

Run the affected runtime tests and build the services to type-check the API test imports.
See [Build and CI](../BUILD-AND-CI.md) for the deployment and browser test matrix.

Test known oversized uploads with an oversized `Content-Length` and no body:
the API deliberately rejects and closes these connections before consumption.
Uploading a full 48 MiB fixture with `fetch` races that close and can report a
transport error instead of the intended `413`. Keep separate small, real HTTP
tests for chunked and compressed body-limit enforcement.

Use the four validation layers intentionally:

- repo-local:
  - proves API correctness, cache/invalidation behavior, config parsing, proxy/image static contracts, hosted-editor seam contracts, and most workflow/runtime-library backend logic
  - this is where `yarn workspace @valerypopoff/rivet-studio-server-api run build`, `yarn workspace @valerypopoff/rivet-studio-server-api run test`, `yarn studio-server:verify:web-pure`, `yarn studio-server:verify:test-style`, and `yarn studio-server:verify:repo-structure` belong
- Kubernetes render:
  - proves Helm chart syntax, local launcher values rendering, chart validation, and rendered control-plane versus execution-plane env/routing contracts
  - this is where `yarn studio-server:verify:kubernetes` and Helm lint/template checks belong
- managed Docker rehearsal:
  - proves managed-state behavior against disposable Postgres plus object storage
  - use this for workflow-storage migration rehearsal, `workflow-storage:verify`, managed endpoint and published web-app measurement, hosted browser flows, and runtime-library install/remove/readiness checks
- live Kubernetes validation:
  - proves the real split topology, ingress/proxy behavior, control-plane versus execution-plane routing, restart boundaries, and execution scaling
  - do not treat chart render success or Docker rehearsal as a substitute for this layer when the question is about real in-cluster behavior

## Storage verification commands

All supported server installations, including local development, use PostgreSQL
and S3-compatible object storage. The old `verify:filesystem` and
`verify:local-docker` compatibility wrappers were removed with their obsolete
filesystem and Compose-profile scenarios.

- `yarn workspace @valerypopoff/rivet-studio-server-api run test:storage-managed`
  creates disposable PostgreSQL/MinIO services and checks project save,
  publication, endpoint execution, recording readback and deletion, without
  creating local project, recording, settings or SQLite files.
- `yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/workflow-storage-config.test.ts src/tests/docker-launcher-env.test.ts`
  checks storage selection and launcher environment contracts, including
  rejection of retired storage selections.
- `yarn workspace @valerypopoff/rivet-studio-server-api run test:migration-managed` checks offline imports and deployment ownership in disposable PostgreSQL and MinIO.

These commands do not replace browser acceptance or live-cluster validation.
Use the managed image/HA rehearsal for the affected deployment lifecycle and
Kubernetes for actual ingress, rolling replacement and scaling behavior.

## Node Library transfer and publication validation

Graph/folder clipboard copies preserve used library definitions and remap destination
ID collisions. Standalone graph exports and cross-project node pastes snapshot
linked nodes; the source project keeps its links. Invalid standalone imports must
fail before replacing the open graph. Publication validates reachable endpoint
graphs and selected web-app actions outside execution and database write locks.
See [publication validation](workflow-publication.md).

### Library history and save integrity

`NodePrefabReferences.ts` enumerates the current
selection and every saved variant; usage badges and deletion guards count one
use per graph/node/definition, including inactive variants and disabled nodes.

`nodeLibraryOperations.ts` owns explicit
create, update, canvas-change, delete, duplicate and paste preparation.
`state/nodeLibrary.ts` checks the current owner, reconciles all graphs and commits
source/graph/recovery changes together. The component retains interaction,
selection and messages; a failed mixed deletion still reports blocked uses and
propagates its original error. Source operations do not add command history.
Bulk deletion builds its live reference index once per attempt, on the first
recognized source. Empty or unknown selections do not trigger a graph scan;
there is no retained reference cache to become stale across edits.

`node-library-references.spec.ts` covers source creation, mixed paste with
unsupported-node reporting, duplication, Alt-drag, deletion and history recovery
in the browser. Reuse the Object and Code cases in `node-editor-ownership.spec.ts`
for source editing, source/project switches and saved-content checks.

Graph clipboard shortcuts, library paste and canvas/component Delete and Space
shortcuts share `utils/editorInputLock.ts` for DOM input ownership. Respect
consumed events, IME composition, text controls, dialog focus and host input locks
before handling a shortcut; also check the live overlay state. `useGlobalHotkey`
retains its caller's text-input option, but dialogs and host locks always block
it. A focused dialog button must not paste or delete a source behind the dialog.
The library browser journey covers both boundaries, and the component-builder
controller test verifies that ordinary deletion works after the input lock clears.

Keep reference policy, source transactions, history and browser tests at their
own boundaries. Clipboard admission scenarios share one mounted fixture; the
Delete/Undo case covers definition and parked-wire recovery together, including
Redo and a second Undo. Do not duplicate those journeys for each individual
guard. The component-controller fixture restores exact global property
descriptors and the prior React test flag, including after unmount failure.

Recovery-map helpers live in `domain/graphEditing/recoverableConnections.ts`;
the state module retains its atom and compatibility exports. History preparation
has no state imports. `state/nodeLibraryHistory.ts` owns the live-registry lookup
and publication. Complete edit/Graph Builder history entries require captures;
their intermediate builders have separate types. The two graph-restoration
orders and existing transfer policies remain separate. Static-data cache writes
retain their existing asynchronous lifecycle after successful source edits.

`nodeLibraryHistory.ts` captures only required valid definitions. Node-restoring
commands and Graph Builder history restore a missing captured definition, retain
a newer valid current definition, and reconcile recoverable connections before
publishing state. Unsafe restoration leaves the history position unchanged.
Delete/Undo carries parked connections with the removed nodes. Undo of Add,
Paste and Duplicate removes only those nodes' recovery entries; a rejected
single-node Duplicate cannot bypass the shared preparation step.
Capturing history remains tolerant of existing damage so deletion and repair
edits are possible. Cut deletes only successfully copied nodes; delayed Graph
Input confirmation also verifies the original nodes and clipboard.

Authoring port inspection treats a missing/invalid library definition as unknown
ports, like an unresolved Subgraph. Preserve existing wires until the definition
can be checked; do not restore parked wires through unknown ports. Once a valid
definition is available, normal connection validation still applies. First-time
Add must reach the shared validation guard even if source geometry is absent.
Undo/Redo resolves plugin availability from the current registry. If a required
type is unavailable, the user sees an error naming it and asking them to
enable/reload its plugin before retrying; graph and history state stay unchanged.

Ordinary managed saves apply `node-library-save-validation.ts` outside SQL locks.
New targets require valid library links. Existing targets may retain or remove
the exact stored draft's unresolved links, but cannot add new ones. Current and
variant selections are distinct; variant IDs survive reordering. Duplicate or
missing IDs use issue counts rather than array positions, so deleting damaged
variants is allowed but duplicating their damage is rejected. Renaming
a graph/title is harmless, while copying a broken link to a new graph/node is new
damage. HTTP 400 retains the editor's unsaved changes. Fresh target identity,
revision conflicts and committed structural receipts retain precedence.

This is a save/authoring check, not a new deserialization rule. Historical files,
raw imports/backups, recordings and execution remain readable. Imported legacy
damage can be repaired in place; a new Save As target cannot inherit the source's
repair exemption. No inspector is called by endpoint execution or ordinary
reference reads, and no schema, worker, capacity or timeout setting changes.
