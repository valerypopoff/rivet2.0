# Studio Server development

Run commands from the repository root. See [Contributing](../../CONTRIBUTING.md)
for toolchain setup and the [installation guide](../../deploy/studio-server/README.md)
for credentials, ports and storage. Start with a disposable installation for
tests that publish projects, delete data or change authentication.

## Setup commands

```sh
corepack enable
yarn install --immutable
yarn studio-server:dev:local-storage
```

The local launcher starts private PostgreSQL and MinIO services. Use
[external storage](external-storage-deployment.md) for an operator-provided
database and bucket. [Server stack](server-stack.md) owns the six environment
and storage combinations, dotenv names, startup order and recovery.

Only frontend source is watched by this container launcher. After changing API
code or its settings contracts, rerun `yarn studio-server:dev:local-storage` to
build and activate the current images while retaining PostgreSQL/MinIO data.
Restarting the existing API container alone still runs the old image. A newly
rebuilt frontend can otherwise expose controls that the older API cannot serve.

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

Cleanup affects stopped containers, unused networks, images and builder cache
across **all projects on the selected host**. It preserves volumes and never
runs Compose teardown. Stopped-container logs and metadata can be lost, and
images may need to be pulled or rebuilt. A prune failure stops subsequent
steps and reports completed cleanup. Test this behavior without contacting
Docker using `yarn studio-server:verify:clean`.

## Choose a check

Start with the smallest test that exercises the changed behavior. Verify
the actual host when behavior depends on a browser, storage service, native
sidecar, proxy or worker. The [CI matrix](../BUILD-AND-CI.md#develop-staging-and-main)
describes branch checks. For a release use [release and recovery](release.md).

| Change | Verify |
| --- | --- |
| API handler or authorization | `yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/api-profile.test.ts` and the owning route tests. Check allowed and denied profiles. |
| Storage or repository lifetime | [Storage commands](#storage-verification-commands) and [focused tests](#verifying-workflow-storage-changes) |
| Execution, cancellation or recording | [Serving paths](#serving-path-regression-checks), [recording durability](recording-durability.md#local-verification) and [worker isolation](hosted-execution-isolation-candidate.md) |
| Workflow library, editor, modal or navigation | Web workspace tests and [Playwright](#observable-playwright-flow) |
| Publishing and web-app access | [Publication](workflow-publication.md) and [web-app access checks](access-and-routing.md#verifying-web-app-access) for OAuth, iframe sessions and revocation |
| Recording UI and statistics | [Families and playback](recording-browser.md#verification), [search and statistics](recording-search-performance.md) |
| Schedules and events | [Scheduled runs](scheduled-runs.md#verification) and [workflow events](workflow-events.md) |
| Shared node or editor behavior | [Cross-host checks](feature-readiness-refactoring.md#verification) and the [refactor matrix](../REFACTOR-BASELINE.md) |
| Images, installation or chart | [Deployment checks](ci-performance.md#deployment-only-changes) and [Kubernetes](kubernetes.md). The cluster rehearsal is for deployment behavior. |

Use `yarn studio-server:build` for cross-package type and compiled-export
checks. `tsx --test` alone can pass with invalid TypeScript fixtures.
`yarn studio-server:verify:test-style` checks suite registration and test
conventions. [Build and CI](../BUILD-AND-CI.md) covers dependency setup and
the product-wide commands.

Finish `yarn test:style` before starting runtime or browser suites. Its asset
checks rebuild the Core outputs that those fixtures import from `dist`.
Run throughput and latency measurements separately from builds and other tests
to avoid resource contention.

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

Append spec filenames or `--grep` to the observer command to focus a run.
Omit the two headless settings to watch an interactive run. The observer
uses the running application. Confirm the host, port and compiled assets
before diagnosing a failure. Use `yarn studio-server:ui:ci --list` to inspect
CI coverage separately.

For [Graph Builder](../GRAPH-BUILDER-DOMAIN.md#model-and-reasoning),
run `yarn studio-server:ui:observe graph-builder-edit-scope.spec.ts` against
the current web build. Start with the default editor settings. The fixture
intercepts requests and supplies synthetic credentials and scripted replies.

- Check the outgoing model and reasoning effort. After **Start over**, try
  another model without submitting. Closing and reopening the dialog and
  reloading the editor should restore the last submitted pair. The drafting
  model in Settings stays unchanged.
- In **Changes**, step from a short node to one with wrapped text above a
  renamed title. Check the red and green text on the old and new names.
  The shared `title:` prefix keeps its normal color. Both line highlights
  and scrollbar markers should follow the title when the comparison fits.
  For longer documents the markers represent positions across the full
  scroll range.
- The [edit scope](../GRAPH-BUILDER-DOMAIN.md#edit-scope) cases cover empty
  and Shift-click selections, required graph choices and permission reset
  on close. Use distinct editable and read-only graphs to keep both pickers
  visible. Check that menus escape the scroll region, **Generate** follows
  all settings and the shortcut hint matches the platform.
  Check that **Allow moving existing nodes** defaults off and resets on close.
  **Allow restructuring within selection** starts unchecked and resets
  when switching to a whole graph. Insert a formatter on the URL wire
  and inspect the HTTP warning in **Checks → Impact**. Refuse a follow-up
  that disconnects the outside port, then Apply the retained first preview.
  The fixture never sends an HTTP request from the workflow.
- The [local behavior check](../GRAPH-BUILDER-DOMAIN.md#evaluation-examples)
  fixture supplies a saved suite through `openNodeTestProject`'s
  `evaluationLibrary` option. In **Checks**, select a complete case before
  generation. An input-only case must be skipped. If a selected case changes
  or is disabled before **Generate**, require a fresh selection. Unrelated
  changes must leave the selection usable. After generation starts, keep
  checking the captured examples. Verify that an incorrect draft triggers
  repair. Correct the output and add a disconnected HTTP
  node. Check for partial evidence, the prior failure and an acknowledgment
  requirement. Remove the HTTP node and check both result columns. Export
  the session trace and verify the attempt outcomes without exposing the
  request, HTTP URL or case values. Add a new
  HTTP operation after the pass and verify that Apply requires fresh
  acknowledgment. Undo that change and apply the passing preview. Neither the
  request nor browser logs may contain private case values. No workflow HTTP
  request should run.
- The [review](../GRAPH-BUILDER-DOMAIN.md#preview-apply-and-history) case
  sends clarification answers and refinement requests through the editor.
  After a refusal or a canceled clarification, the previous preview must
  still be ready to apply. One Undo must reverse the entire applied change.
  The scripted provider requests caller lookup and node inspection, then
  updates the prompt, adds an output, wires it and removes an obsolete
  node in one composition. Verify the protected-settings warning in preview
  and the removal label in **Changes**. A refinement changes only the prompt
  on that same draft. Compare **All changes** and **Last AI edit**.
  **Undo last AI edit** restores the earlier conversation and draft.
  Refine again and check that the editor still receives one history entry.
  Check that the provider receives the configured prompt. Keep protected
  settings and private caller details out of requests and browser logs. The
  **Checks** tab identifies the affected caller locally by workflow name.
  Run the [offline editing
  regression suite](../GRAPH-BUILDER-EVALUATION.md#editing-existing-workflows)
  to verify edits against the original project and check caller behavior.

The helper scenarios open an empty saved graph, a project with an unrelated
workflow and a project with no saved graphs. Compare **Fit** and **Focus
edits**, refine just the helper and undo that refinement privately. Verify
that the helper keeps its ID. Apply, Undo, Redo and save with Ctrl+S. On
the transient canvas Undo must remove both new entries and Redo must restore
the entry point. Check the [node titles](../GRAPH-BUILDER-DOMAIN.md#naming-nodes)
in the preview and after reopening. The helper should show `Text - Welcome`
even after a settings-only refinement. The saved caller should show
`Subgraph - Call greeting`. Existing titles should remain unchanged.
Keep the hosted load and save routes in this test. Loading supplies the
revision required for a normal save. The provider and hosted API are
simulated, so no model credentials or real projects are needed. For the
optional full-corpus layout check, follow the [offline replay guide](../GRAPH-BUILDER-EVALUATION.md#offline-workflow-reconstruction).
Run the fixed designs and [paired edits](../GRAPH-BUILDER-EVALUATION.md#editing-existing-workflows)
separately. The layout spec checks rendered card IDs and measures the full
wire paths. It checks empty canvases directly in the saved project. An edit
must preserve existing positions and avoid new obstructions.
When checking a linked library node, compare the body rendered by the editor
with the space reserved in the draft. For return wires, check the horizontal
bridge and both turns.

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

### Browser fixture safety

Prefer mocked routes when testing interaction alone. Seed the hosted editor
bootstrap alongside local browser state. Use Playwright's request context
for setup and cleanup. Keep fixture dependencies in the web workspace.
For tests that create real state, verify the deployment is disposable,
explicitly enable managed mutations when required and remove only the
records owned by the fixture. Never point those checks at an existing
installation.

### Check `callParent` against local Studio Server

Use the [example project](../../examples/call-parent/Call%20Parent.rivet-project)
and [parent page](../../examples/call-parent/index.html) to exercise a published
action through the proxy, execution worker and iframe. Use a local HTTP proxy
on `127.0.0.1` or `localhost` with the default `/apps` route. Serve the parent
on a different port. The example uses ports 8081 and 8092 respectively.

1. Import the project and publish its **Call Parent** web app as
   `call-parent-demo`. The browser check uses a fresh session. If OAuth is
   enabled, select **Allow public access** only for this sample app on localhost.
   Leave server authentication and other apps unchanged.
2. From the repository root, serve the example directory in another terminal
   with `python -m http.server 8092 --bind 127.0.0.1 --directory examples/call-parent`.
3. Open `http://reader.localhost:8092/?rivetPort=8081` in Chromium, substituting
   the Rivet proxy port. This page embeds `rivet.localhost`. To compare with a
   same-site iframe, open `http://127.0.0.1:8092/?rivetPort=8081` instead.
   Enter a reply on the parent page and click **Ask parent** in the iframe.
   Check the question in the received `getData` request. The workflow must
   display the reply text and the receipt generated by the parent for that call.

Run the live check from the repository root. It sends two different requests
per host pair and verifies that the workflow displays each matching reply
and receipt. It checks `Sec-Fetch-Site` for the two loopback cases above.
The third case embeds `rivet.example` from `reader.test`, mapping both names
to loopback only in the test browser. No public tunnel is needed.

```powershell
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
$env:PLAYWRIGHT_BASE_URL = 'http://127.0.0.1:8081'
$env:PLAYWRIGHT_CALL_PARENT_PORT = '8092'
yarn studio-server:ui:observe rivet-web-app.spec.ts --grep 'live callParent'
Remove-Item Env:PLAYWRIGHT_CALL_PARENT_PORT
```

Omit `PLAYWRIGHT_CALL_PARENT_PORT` to skip the live check. To retire the
demo, stop the example HTTP server and unpublish the sample app.

### Desktop browser harnesses

Most hosted regressions should use a fixed production preview to avoid HMR
changing ownership during a test. `desktop-project-bundle.spec.ts` and
`desktop-evaluation-startup.spec.ts` mount desktop hosts that import `/@fs/`
modules and Vite's source shims. They require the web package's `dev` server. Use a separate loopback
port and set `PLAYWRIGHT_BASE_URL` to it. Let initial dependency optimization
settle before the qualification run; an optimization reload can split React
module identities in this custom host. Do not edit source while it runs.
Run observe suites sequentially: their report and trace directories are shared.

The startup spec combines unavailable evaluation history with invalid preferences
and a failed environment lookup. On reload it blocks the IndexedDB getter,
restores access and uses **Retry loading** to verify that the first edit survived.
The bundle spec covers the desktop project adapter. For filesystem identity and
hard-link checks, also run `cargo test --manifest-path packages/app/src-tauri/Cargo.toml --locked`.

### Browser fixture API isolation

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
Scope catch-all API mocks to paths starting with `/api/`. Vite also serves
editor modules under paths containing `packages/core/src/api/`.
Match recording catalog mocks by pathname with optional query parameters. The
browser requests `includeEvidence=true`; an exact URL glob without that query
silently bypasses delayed/error responses and invalidates those regression tests.

## Workflow library checks

Run the affected tree, publication and editor specs. Check each mutation
through the next refresh, including a failed refresh after a committed write.

| Scenario | Expected result |
| --- | --- |
| Create, import or duplicate | The new entry appears once under the intended parent. Preserve selection and unsaved content in other projects. |
| Rename, move or delete | Update open paths and descendants by identity. Reject conflicts and stale confirmations. Check drag/drop and keyboard entry points. |
| Save or publish a changed project | The draft and published states diverge until publication. The published snapshot remains usable during a draft edit. |
| Change web-app access | Save access independently of graph changes. Verify private, anonymous, reconnect and revocation cases against the selected slug. |
| Download or reopen | Check the saved artifact separately from the live editor, including datasets, references and recovery after reload. |

See [publication](workflow-publication.md) and [project bundles](project-bundles.md)
for mutation preconditions, identities and recovery.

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

## Storage verification commands

Both storage choices use PostgreSQL and S3-compatible object storage.

- `yarn workspace @valerypopoff/rivet-studio-server-api run test:storage-managed`
  creates disposable PostgreSQL/MinIO services and checks project save,
  publication, endpoint execution, recording readback and deletion, without
  creating local project, recording or settings files.
- `yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/workflow-storage-config.test.ts src/tests/docker-launcher-env.test.ts`
  checks storage selection and launcher environment contracts, including
  rejection of retired storage selections.

These commands do not replace browser acceptance or live-cluster validation.
Use the managed image/HA rehearsal for the affected deployment lifecycle and
Kubernetes for actual ingress, rolling replacement and scaling behavior.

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
| Endpoint and project statistics, recording families | `recording-statistics.test.ts`, `recording-workflow-scope.test.ts` | `test:statistics-managed` |
| Settings and runtime-library storage | `settings-repository.test.ts`, `workflow-storage-config.test.ts`, `runtime-library-cleanup.test.ts` | `test:storage-managed` |

Use `withMemoryAppSettings` for unit cases that need the settings contract.
Supply a saved row through `withDeploymentStorageSettings` when testing URL
inference or explicit object locations. Configure the backend before calling
`seedDeploymentStorageSettings` so a missing database cannot silently select a
unit fixture. Keep file fixtures only where file access itself is being checked. For cleanup tests, include enough inactive releases
to exceed the retention floor and assert the original deletion plan before
changing which release is active.

Use `helpers/managed-test-database.ts` for SQL suites. It runs the production
migrations on a disposable PostgreSQL instance. Each suite resets the tables
and session settings it changes between tests. Use `helpers/managed-api-storage.ts`
when multiple API processes need a common database and a pre-created MinIO
bucket. Keep reusable data builders under `helpers/` so importing a fixture
cannot register an entire second test suite.

Exercise shutdown both before construction and during initialization. Close
producer admission before waiting for initialization. All startup callers must
observe the same failure and a retry must wait for successful cleanup.
`drain()` joins producers and flushes persistence. `dispose()` waits for that
drain before releasing the managed context.

For reference lookups, check the deadline during initialization, pool handoff
and active SQL. A lost write or commit acknowledgement must discard the
connection without replaying the write.

Use `createWorkflowRecordingQueue` directly for admission, backpressure and
policy tests. Use `managed-recordings.test.ts` for storage and retention.
In `recordings-store.test.ts`, hold the first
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

Run `test:async-managed` and `test:scheduled-managed` when changing shared execution
or lifecycle behavior. Both use isolated PostgreSQL. The async suite also uses MinIO.
For browser-visible execution/recording changes, use the required headless observe
runner with `workflow-async-recording.spec.ts`. The disposable API serves real
recordings and the hosted UI can run from a local preview.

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

Managed execution concurrency tests cover published/latest endpoint and web-app
loads. Concurrent callers still share one route/object load but must not share
mutable project, attached-data, dataset-provider, access-list or diagnostic state.
All four paths reject artifacts whose project identity differs from the route's
selected workflow, before returning executable state.
Publication regressions mutate a caller-owned precondition object during artifact
preparation and require a stale-draft conflict with no route/history writes.

Focused API tests include `parsed-execution-cache.test.ts`,
`managed-schema-cutover.test.ts`, `release-maintenance.test.ts`, `metrics.test.ts`,
`managed-execution-service.test.ts`,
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

Check that readers understand the running Evaluation header and pending
projection index. Follow the [schema compatibility rules](release.md#schema-compatibility)
before changing persisted representations.

## HTTP body lifecycle verification

Media admission must match the JSON parser (`application/json` and `application/*+json`, not arbitrary `+json` suffixes). Check already-disconnected requests before installing stream listeners: authorization can await storage while the client disconnects, so relying only on future abort events strands parser capacity until timeout.

HTTP body lifecycle regressions live in `src/tests/body-admission.test.ts` in the API package. Test open uploads, not just complete buffers: overflow must return 413 before EOF, and cancellation must detach readers and close decoders before releasing permits. `body-reader.ts` owns bounded receipt; Express parses only the resulting finite stream. Never replace that boundary with a live Express parser, whose error path can drain an upload until EOF.

Reader saturation queues at most 64 paused requests for one second; byte-budget saturation still rejects immediately. Preserve the synchronous fast path, FIFO grant checks, original settings/correlation context, and overall receive deadline. If event-loop work delays both timers, report whichever deadline expired first; a late receive timer must not replace an earlier queue-capacity expiry. The body-reader reports the counted decoded size only after successful parsing and buffer cleanup; middleware commits that smaller reservation only on successful settlement. Keep cancellation/grant races and long-running handler ownership covered.

Keep deadline and discard-boundary checks deterministic with controlled clocks. The default-policy test verifies all 64 waiters and the 999/1000 ms expiry boundary without sleeping. Burst and settings-context tests use a longer test-only admission budget so host scheduling does not become a performance assertion; production timing is measured separately. Real HTTP tests still cover partial uploads, decoding, terminal responses, keep-alive reuse and shutdown. Reuse the common HTTP server harness, bound client requests, handle response errors, and wait for observable upload/queue events instead of arbitrary sleeps. Retain the delayed-response socket test because it verifies Node's actual flush/close behavior beyond the discard deadline.

For large rejected uploads, wait for the existing bounded discard before forwarding a parser error. Otherwise `Connection: close` can reset a client still sending its body, replacing the useful `413` with `ECONNRESET`. Cover the actual web-app preflight/body-limit route and a large upload paused before parsing. Keep the discard bounded at 250 ms, preserve the original request context through the wait, and never delay successful requests on this error-only path.

Use the same error-forwarding path for unsupported media types detected before admission. Those requests need the same bounded discard and terminal response as size or encoding failures. Count declared and decoded `413` rejections once, at middleware settlement; do not also increment the same counter in the admission controller.

Proxy fixtures must use the shipped body-size limit and assert the API's JSON error code, not only the HTTP status. Otherwise nginx's default 1 MiB rejection can make an API size-error test pass without reaching the API.

Authentication and web-app preflight denials also happen before body parsing. Send their terminal responses through `sendRejectedBodyResponse`; simply starting a discard and immediately sending JSON still races large uploads. `closeResponseConnectionAfterFlush` is only preparation for a later error formatter, which must use the same awaited response path. Successful requests do not enter either rejection path. Keep published/latest missing-app responses, authentication decisions, client disconnects during discard, and response-writer failures covered by the real HTTP tests.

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

Run `yarn studio-server:ui:ci --list` to check test discovery after changing
shared API imports. Both Playwright configurations leave JSON modules to
Node. Otherwise Playwright parses the release graph as JavaScript when
loading the bundle and hosted subgraph fixtures, before any test runs.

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

Use the API latest-workflow debugger tests to exercise retirement and mixed-version
protocol behavior. Run the backend restart browser scenario for recovery of unsaved edits.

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

## Editor and dashboard regressions

See [architecture](architecture.md#hosted-editor-integration-boundaries)
for responsibilities and [editor bridge](editor-bridge.md) for the
wrapper protocol. Test state changes through the visible editor and the
saved or recovered project.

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
The Transactional Graph Builder positioner overrides the shared width variables
to allow up to 1420px for the conversation and graph comparison. The same
viewport gutters apply. Its workspace consumes the Run shortcut so that
Ctrl+Enter or Cmd+Enter in the composer sends a message without running the project.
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

## Decision AI question instructions

See the [Decision AI guide](../CLASSIFIER-NODES.md#images-in-question-instructions)
for supported models, question-local images and the shared State input.

`decision-question-images.spec.ts` checks both image wiring forms and text-only
messages passed through Array, using actual browser graph execution and recorded
outputs without paid provider calls. Empty typed image/message arrays fail early.
The same fixture also selects Bounding Box, restores hidden Choice settings on
type changes and executes a criteria-free Box definition. Jev 1.14 and 1.16
require a shared or question-local image for Box. Liquid d1.3-ultra requires
exactly one shared image. Unsupported Profile candidates fail before HTTP. See
[Bounding Box contracts](../CLASSIFIER-NODES.md#bounding-box-questions).

## Canvas checks

Use [the connection visibility tests](../CANVAS-INTERACTIONS.md#connection-visibility-during-panzoom)
for panning, zoom, resize and authored bends. Run `yarn test:app` for geometry
and hook lifetimes. Keep `scripts/ci/editor-test-shards.mjs` and its coverage
assertion in sync when renaming browser scenarios.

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

## Local service debugging

The supported local stack is `yarn studio-server:dev`, using PostgreSQL and
MinIO.
Use the managed container stack for normal development and full hosted browser
checks. Component-level Vite/API/executor commands are debugging tools; they
still require the managed deployment configuration.

The executor receives runtime settings through the authenticated loopback
endpoint. Keep the existing trusted-proxy and UI authentication boundaries;
browser code must never receive the shared key or internal proxy-auth header.

### Development frontend source-read failures

If Vite reports an intermittent `EIO` reading a source file, compare the same
file on the host and through the read-only source mount. A later successful
read can coexist with an unhealthy mount. Check the compiler diagnostic
before changing source or dependency versions.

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

## Proxy DNS recovery and health

Proxy startup fetches the authenticated, read-only
`GET /internal/app-settings/proxy-config` snapshot before starting Nginx. The
request barrier must permit this exact method and path while storage admission
is paused, so the proxy can restart. The route still requires proxy
authentication and returns `Cache-Control: no-store`.
Do not broaden this exception to other internal routes, writes, or public GET
execution routes. `api-profile.test.ts` recreates combined/control API apps after
persisting a maintenance marker and checks rejected credentials, method/path
lookalikes and continued execution/write fencing.
`vm-migration-maintenance.test.ts` checks the exact recovery routes and verifies
that reading them preserves a damaged maintenance marker. The executor also
honors an existing pause in `RIVET_VM_MIGRATION_CONTROL_ROOT` when configured.
Run `yarn studio-server:verify:executor-retirement` to verify that removing a
test pause restores admission and that normal retirement tracks accepted editor
work without writing lease files into the old control directory.
See [repository test guardrails](../BUILD-AND-CI.md#yarn-teststyle) for fixture reads.
The companion executor startup configuration exception is also exact `GET` only;
its loopback, proxy-token and executor-token requirements remain unchanged.

See [proxy address recovery](access-and-routing.md#proxy-address-recovery-and-health)
for upstream groups, DNS refresh, redirect handling and health checks.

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
For analytics, check which reports users can run. Applying the
[Combine events limit per period](workflow-events.md#combine-events) lets
existing saved queries cover larger ranges in the explorer and web apps.
That warrants a server minor release even though the query format stays the same.

These private package versions are release metadata, not npm publication or
container selectors. Studio Server images are built together from one Git
commit and promoted by immutable OCI digest. The Helm chart's `version` and
`appVersion` are separate chart metadata and must not be changed merely to
bump the private workspace manifests.

For schema changes, check the [migration and reader bounds](release.md#schema-compatibility)
separately from package versions. The Kubernetes contract checks compare
rendered Helm settings with the migration owner, including a serving-only
rollback window.

[Recording durability](recording-durability.md) documents acceptance,
recovery and mixed-version activation rules. An additive schema alone does not
make an old garbage-collection owner safe for pending handoffs.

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
  - use this for managed endpoint and published web-app measurement, hosted browser flows, and runtime-library install/remove/readiness checks
- live Kubernetes validation:
  - proves the real split topology, ingress/proxy behavior, control-plane versus execution-plane routing, restart boundaries, and execution scaling
  - do not treat chart render success or Docker rehearsal as a substitute for this layer when the question is about real in-cluster behavior
