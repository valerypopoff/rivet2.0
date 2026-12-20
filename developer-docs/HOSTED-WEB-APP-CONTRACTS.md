# Hosted And Web App Contracts

Canonical guide for embedding Rivet and serving declarative Rivet web apps.

Hosted WebSocket sessions may provide `isAuthorized`, a synchronous cached-policy
check performed before every client frame is parsed or dispatched. A false result
or thrown error terminates the connection. Hosts still own upgrade authorization
and idle-connection revocation. The debugger/app-executor host optionally supplies
`authorizeClient` for upgrade checks and five-second reauthorization; standalone
defaults are unchanged. See [Studio Server client trust](studio-server/trusted-clients.md).

## Hosted Editor

`RivetAppHost` installs the same app providers used by desktop and exposes wrapper
policy through `ui`, executor configuration, and `RivetWorkspaceHost`. Wrappers own
their shell, authentication, persistence, publication, and route mapping. They do
not import app-internal atoms.

Hosted shells receive `RivetWorkspaceHost` through `onWorkspaceHostReady` or
`RivetWorkspaceHostBridge`. `workspaceHost.saveCurrentProject()` is the supported
imperative Save command for wrapper-owned buttons and shortcuts originating outside
the editor iframe. It runs Rivet's normal workspace save transition: the live graph
is merged into the captured project/payload snapshot, the IO provider's project
write completes, the saved digest and dirty flags are reconciled, normal
notifications and error handling run, and `RivetAppHost.onProjectSaved` is emitted
after persistence. It resolves `true` only for that completed save and `false` when
there is no active project, Save As is cancelled, or the required persistence fails.
Download-only providers return `false` and retain dirty state because initiating a
download does not confirm a file write. Concurrent
requests for the same project within one mounted workspace share one in-flight
persistence operation. Wrappers must not import `useSaveProject`,
`useWorkspaceTransitions`, or dirty-state atoms.

Browser recovery is a separate acknowledgement. After a successful project write,
checkpointing is requested without delaying or converting Save into a failure.
Explicit recovery flushes still reject on backend/transaction/read-back failure;
the recovery owner retries automatically and warns only when unsaved work remains
at risk. Legacy Evaluation migration must complete before overwriting its source
project/sidecar; that prerequisite is not optional recovery bookkeeping. See
[Browser recovery](./EDITOR-WORKSPACE-STATE.md#browser-recovery).

A hosted save captures one project ID, path, and snapshot before persistence. Users
may switch tabs while it runs: the Core completion records the saved path on that
originating tab only while its path binding is unchanged, without replacing newer
tab metadata or snapshot state and without changing the active tab's loaded path.
A concurrent rename or move preserves the newer path, remains dirty, and sets
`onProjectSaved.pathChangedWhileSaving`, which makes the hosted wrapper skip stale
title/path reconciliation. If newer project or data edits exist
when it completes, they remain dirty and the user is told that an earlier version
was saved; same-project repeated Save requests still share that operation and do
not queue a trailing save. `onProjectSaved.hasNewerUnsavedChanges` lets a wrapper
preserve the matching dashboard dirty marker instead of clearing it blindly.

For a normal hosted **Save**, `HostedIOProvider` sends the project metadata ID and
an `in-place` save intent in addition to the tab path. The server treats that path
as a hint: if another administrator has renamed or moved the project, it resolves
the unique current owner by immutable ID, persists at that canonical path, and
returns it to Rivet's workspace transition. A deleted or ambiguous owner is a
conflict, never a new project at the stale path. **Save As** remains path-directed
and intentionally does not reuse the open tab's in-place revision precondition.

Normal hosted loads and saves also carry an opaque project-content revision. Managed
storage uses its draft revision ID; filesystem storage hashes the canonical project
and dataset sidecar together. A remote content revision seen through the workflow
tree is held as pending rather than silently becoming the next save precondition.
The dashboard keeps every open tab in place and presents a persistent **Reload** /
**Keep mine** notification, even when the local tab is clean. Reload explicitly
replaces the selected active or inactive tab snapshot with the latest server data;
Keep mine authorizes only the next explicit in-place Save to overwrite that exact
remote revision. Until either choice, save fails locally, and the server repeats the
same compare-and-swap check so an unseen later remote write cannot be overwritten.
This is a choice between saved versions, not a merge or live-collaboration feature.

`onProjectSaved` is an observer, not part of persistence ownership. A synchronous
throw or rejected promise from wrapper callback code is logged without changing a
successfully persisted save into `false` or repeating the persistence operation.

### Verified path moves and execution continuity

After verifying a same-document server rename/move, hosts use
`RivetWorkspaceHost.moveProjectPaths(...)`. Identity-keyed reconciliation may use
`updateProjectMetadata(id, patch, { path, persistedExternally: true,
changeSource: 'external-wrapper-rename' })`. These existing APIs preserve a live
execution binding only when project ID and bundle membership are unchanged and
both paths have unique open owners. Active and inactive source/receiver display
continues; no execution, upload or save is replayed. Consecutive moves read current
store metadata, not a render's old path. These calls do not validate or perform
the server/file operation themselves.

An unmarked path reassignment, ambiguous mapping, membership change, close/reopen
or content replacement keeps the ordinary lifetime fence. Do not use rename
metadata to open another file under an old lifetime. Context, dirty baselines and
accepted recording persistence keep their established ownership.

### Settings and project-context ownership

`ui.debuggerConnection` optionally supplies `getDefaultUrl()` and `normalizeUrl()`;
App's shared connection-settings hook owns the legacy stored preference, fallback
and submission policy. Defaults are evaluated at use time, not cached at module
import or persisted merely by opening the panel. Stored custom strings survive;
invalid legacy values fall back without overwriting storage. Normalization is
used for display, submission and explicit writes. A blank submission uses the
current host default; desktop omission retains `ws://localhost:21888`. Typed
drafts are not overwritten by preference hydration. The connection panel focuses
its URL once on opening, keeps a hydrated default selected only while the field
is focused and untouched, and does not steal focus or reset a typed draft's
selection. Enter confirms a connection except during IME composition; Cancel
and composition confirmation never connect or persist the draft. Hosted shells set
`ui.checkForUpdates: false`; force does not bypass a host opt-out. Native/platform
checks and the shared desktop updater remain intact.

`workspace.deleteProjectContext(projectId)` removes editor-local context after
the host confirms a project deletion. It resets live values and awaits the
durable `project` recovery flush, rejecting a failed flush. It does not delete a
project file, remote project, datasets or other projects' context. Ordinary tab
close only releases context atom cache entries and retains persisted values.
Hosts must pass the authoritative deleted project ID, not infer it from the
currently active tab. This operation also works for closed tabs and needs no
saved-project/database schema change.

The Context Value editor ignores Enter while IME composition is active in either
field. A single form-level handler owns ordinary Enter submission, preventing a
second native submit; Save, Cancel and Delete retain their existing actions. If
the edited key disappears (including public context cleanup), the dialog is
immediately excluded from rendering and its edit state is closed, so the stale
draft cannot be used to restore a deleted value. Project activation continues to
close project settings through the existing workspace transition.

Context cleanup failure does not imply durable deletion: the returned promise
rejects, the last verified checkpoint remains intact, and the live context stays
cleared. An explicit retry can commit that deletion without erasing another
project's context. Do not silently restore the removed live values or claim a
failed checkpoint write succeeded.

### Preparing and activating projects

Selecting an open project activates its existing workspace rather than reopening
its saved file. It does not reset unsaved content or the saved baseline. Explicit
reload/replacement is a different operation, with identity/path checks and a new
clean generation. Hosts must use `RivetWorkspaceHost` rather than implementing a
second activation or dirty-state owner.

Hosts pass optional `providers.projectActivation` to customize Evaluation-cache
lookup/fill and executor-mode normalization. App's `useActivateOpenedProject`
reads this policy directly: tab selections, file-picker activation and workspace
commands all keep the same snapshot, identity, cancellation and saved-baseline
rules. Do not alias `useLoadProject` or copy its activation logic into a wrapper.
No policy means the ordinary Browser/desktop behavior is unchanged.
An asynchronous activation captures the target's existing binding token as well
as its path/membership. An explicit same-path snapshot replacement or bundle
rebinding invalidates that preparation: its old Evaluation cache, saved baseline,
selection and error notifications cannot be published into the new tab lifetime.

`providers.openedProjectSync` selects `mode: 'explicit-tabs'` for hosts whose
workspace commands own tab opening/closing. The shared editor synchronizer owns
legacy registry/snapshot recovery, closed-tab suppression, path/graph isolation
and executor metadata. The host supplies only title resolution and an optional
open-ID notification for cache pruning; these callbacks never write editor atoms.
Without this policy the standalone editor retains automatic scratch-tab
registration and authored project titles. Dirty baselines remain exclusively
owned by `useSyncProjectDirtyState`, never the title or recovery adapter.
Normalization repairs metadata and legacy snapshots together, before dropping
legacy embedded project payloads; a valid newer snapshot is never replaced.
Project IDs remain opaque strings, not Object member names. Registry/snapshot
recovery and observation state must distinguish own entries from inherited
properties; do not reserve names or rewrite IDs to work around dictionary bugs.

For context menus, `ui.contextMenu` supplies only an external-dismiss
subscription and optional focus release. The shared App hook owns positioning,
target traversal, open state, Escape and outside clicks. Hosted mode subscribes
to the other same-origin surface only while a menu is open, removes listeners on
closure/unmount, and releases focus only if the closing menu owns it. It must not
forward input events, dismiss modals or steal focus from the other surface.

`IOProvider` accepts optional `ProjectLoadOptions` (`signal`, `deferCommit`,
`activateDatasets`) and may return a `LoadedProjectData.commit(isCurrent)` hook.
Prepared bytes are not permission to publish revision bindings or imported data.
The caller checks selection/tab ownership, invokes deferred provider work with
the same guard, rechecks, then installs the workspace. Inactive refresh uses
`activateDatasets: false` so it cannot replace the active dataset owner. Existing
providers without these optional hooks remain compatible, but their late results
must still be discarded by the caller.

Hosted fetch and worker deserialization honor cancellation and bounded deadlines;
late worker replies are ignored, and an unusable worker is recreated. Editor-tab
activation prepares outside a serial lock and can supersede old reads. The hosted
dashboard bridge retains its ordered command lane; native file-picker interaction
has no artificial timeout. Derived static-data cache hydration is not workspace
authority and cannot block a later activation. See
[activation ownership](./EDITOR-WORKSPACE-STATE.md#project-activation-and-content-replacement)
and [Editor Bridge](./studio-server/editor-bridge.md#message-flow).

Editor-focused Save shortcuts are owned declaratively by Rivet:

```tsx
<RivetAppHost
  ui={{
    keyboardShortcuts: {
      saveProject: true,
    },
  }}
/>
```

This enables only the platform Save chord for hosted ownership. The wrapper should
remove its iframe-local Save listener and call `workspaceHost.saveCurrentProject()`
only for wrapper-owned Save buttons or shortcuts originating outside the iframe.

## Declarative Web Apps

`Project.uiGraphs` stores declarative UI resources. UI graphs are not executable
workflow graphs and cannot be a Main Graph. Actions target ordinary graphs in the
same project.

Shared component and interaction semantics live in core's UI-graph runtime model.
React desktop preview and the generated Node client both use
`createUiGraphInteractionController(...)` for UI state, per-button running/errors,
abort propagation, and stale-patch protection. Clipboard fallback and JSON downloads
also use core's browser-runtime helpers; only React-versus-direct-DOM rendering and
Markdown integration remain host adapters. A cross-host JSDOM parity test executes
the same UI graph through both adapters. The generated client is a checked artifact;
`packages/node/scripts/build-web-app-client.cjs --check` must fail when its source
changes without regeneration. Its build script fixes esbuild's working directory to
the Node package, so generating from the repository root or through a workspace
command produces the same artifact.

Response-inspector request counts and profile-attempt omission notices share
Core's `AgentResponseTracePresentation` with the editor. A shared profile-row
cap can omit requests or decisions; do not assign its omissions to only one
section. Legacy classifier counts inferred from capped rows explicitly say
**retained evidence only**. Explicit pre-cap counters are displayed unchanged.

Core's `normalizeUiGraph(...)` / `normalizeProjectUiGraphs(...)` functions are the
shared structural boundary for wrapper-provided snapshots. They validate every
component and `runGraph` action discriminator and required field, and report
`UiGraphNormalizationError.issues` with UI graph IDs, component indexes, nested
binding indexes, and field names. The only automatic migration repairs missing,
blank, or duplicate legacy component IDs. A wrong-type ID, unknown component,
missing action/state key, or invalid enum is rejected rather than reaching a
renderer. Hosted editor project snapshots are normalized before app state is
updated, and the Node serving APIs normalize direct inputs before rendering or
dispatch.

### Workflow events dashboard components

Studio Server offers `eventTable` and `eventChart` in the web app builder.
Each has an independent component ID and a `saved` reference containing the
source kind (`query`, `combine` or `report`) and UUID. An unfinished component
shows a selection prompt. A standalone renderer without this capability
shows an availability message.

The editor host supplies the React preview and catalog path. The generated
client loads the same `WorkflowEventDashboard` viewer from its app's
`dashboard.js` only when a card needs it. The API workspace's `build:dashboard`
step bundles the viewer and its CSS for the API image so apps do not depend
on the operator site. Source-mode servers build the module on first use.
Restart the source API after changing the viewer to refresh its cached copy.

Use the web app renderer's card, button and loading indicator classes in
the dashboard. Inputs and selects use the same `--rivet-web-app-*` variables
as ordinary fields. The builder and published app share those defaults and
can inherit the host's Rivet theme.

These components have no workflow actions or state bindings. The preview
uses operator access. The app client sends the component ID and page
revision to its own app route.
Keep unrelated dashboard cards mounted when editing another component or
rerendering after an action. See [Workflow events dashboards](studio-server/workflow-events.md#web-app-dashboards)
for sharing rules and the lifecycle of saved definitions.

## Node Serving API

- `renderRivetWebAppHtml(...)` renders the document/runtime payload.
- `runRivetWebAppAction(...)` validates mappings and runs the target graph.
- `prepareRivetWebAppAction(...)` exposes the validated processor before its
  one-shot `run()` for transports that attach progress listeners or recorders.
  A host that abandons a prepared action must call its idempotent `dispose()`.
- `createRivetWebAppHandler(...)` provides the Fetch-style reference host.
- `createRivetWebAppWebSocketGateway(...)` provides the resumable long-running
  action protocol for an authenticated `ws` connection.
- `getRivetWebAppAssetManifest()` exposes the immutable browser assets for
  lower-level or CDN-backed hosts.

`createRivetWebAppHandler(...)` validates and applies legacy ID repair to the
project's complete `uiGraphs` collection when the handler is created. Lower-level
`renderRivetWebAppHtml(...)` and `runRivetWebAppAction(...)` validate the selected
UI graph directly. Wrappers should surface `UiGraphNormalizationError.message` (or
its structured `issues`) as a project/publication configuration error; it is not an
action request error and should not be retried.

`validateProjectUiGraphButtonBindings(...)` is the publication/load preflight for
hosts that want to inspect every web-app button without mutating an immutable
revision. Hosted action execution runs the same component-level preflight and
rejects stale or ambiguous mappings as `400` with code
`invalid_button_bindings`. Omitted inputs and outputs remain valid because graph
defaults and intentionally ignored outputs are part of the action contract.

### Asset And CSP Modes

`inline` is the default asset mode and keeps each HTML response self-contained.
`external` mode removes inline style and executable script content from the page.
The reference handler serves its content-addressed CSS and JavaScript below
`<basePath>/_rivet/assets`; that path is reserved while external mode is active.
The asset route supports `GET` and `HEAD`; neither successful nor missing `HEAD`
responses include a body. Asset responses use one-year immutable caching, strong
ETags, explicit MIME types, and `X-Content-Type-Options: nosniff`. HTML tags also
carry SHA-256 Subresource Integrity metadata.

Wrappers that call `renderRivetWebAppHtml(...)` directly should serve the entries
from `getRivetWebAppAssetManifest()` and pass their route or absolute CDN URL as
`assetBasePath`. Use each entry's `content`, `contentType`, `etag`, and `fileName`
without rewriting the content or filename. A cross-origin asset host must permit
anonymous CORS because the generated tags combine SRI with
`crossorigin="anonymous"`.

The serialized UI graph and initial state live in a non-executable data attribute,
not an inline bootstrap script. External same-origin mode therefore supports a
strict `script-src 'self'; style-src 'self'` policy. For self-contained pages,
`renderRivetWebAppHtml(...)` accepts `cspNonce`; the reference handler's
`resolveCspNonce(request)` resolves one per HTML response. Rivet applies that value
to every inline style/script tag (and external scripts for `strict-dynamic`
policies), but the host owns nonce generation and the matching
`Content-Security-Policy` response header. Never reuse a nonce between responses.
Node clipboard behavior is owned by App's shared `useCopyNodesHotkeys`, not a
hosted module replacement. Optional `ui.nodeClipboard.useHoveredNodeFallback`
enables hover-only copy/duplicate; `nativeEvents` enables capture-phase browser
clipboard events and shortcuts. Neither option changes cut's selection rule.
Commands read the current provider store; text/modal/overlay input stays with
its owner and no modifying request is replayed. See the
[editor bridge clipboard contract](studio-server/editor-bridge.md#copypaste-behavior).

The shared clipboard fallback uses a renderer CSS class rather than assigning DOM
inline styles, so copying output does not weaken that policy after first paint.
The packaged Markdown stylesheet uses a data-URL mask, so a complete host policy
also needs `img-src data:`; allowlist any remote Markdown image origins separately.
Handler tests boot the external page and reject browser assets that introduce
`eval(...)` or the `Function(...)` constructor, preserving operation without
`'unsafe-eval'` as dependencies change.

Processor options are action/request scoped. Wrappers retain Express/Fastify route,
auth, revision, storage, recordings, headers, and error-envelope ownership.
`revisionKey` is an opaque consistency token, not authentication; stale actions
return the machine-readable `revision_mismatch` conflict used by the shared reload
modal.

Knowledge Source nodes use the same host seam across HTTP and WebSocket actions. A
static handler/session can provide `knowledgeStores`; request-scoped
`createProcessorOptions(context)` takes precedence. The registry contains live store
callbacks and is not browser state. Authenticated and multi-tenant hosts should build
it after resolving the request identity. See
[Provider-neutral Knowledge Source API](./KNOWLEDGE-SOURCE-API.md).

The generated browser client reads every action response body as text once before
attempting to parse the JSON action protocol. JSON errors continue to use their
`error` and `code` fields, including the `revision_mismatch` reload flow. A failed
empty, HTML, or other non-JSON response is rendered only as its HTTP status message
(for example, `413 Request Entity Too Large`), never as proxy content or a JSON
parser error. A successful non-JSON response is treated as an invalid action
response.

Each workflow-bound component has a narrow state boundary. The React preview and
generated browser client project UI state for a Button to only the data keys named
by that button's graph input bindings. Chat projects its own validated user/assistant
conversation and any data keys named by its additional input mappings, excluding its
draft and every unrelated app key. Action input resolution then sends the latest user
turn separately and converts only earlier turns into the native history Data Value.
Chat messages may additionally contain an optional browser-owned UTC ISO timestamp.
The browser stamps a user turn when it is submitted and stamps an assistant turn when
the completed action result arrives, so hosted HTTP and WebSocket responses use the
actual browser receipt time rather than a server clock. Timestamp metadata persists
with browser chat history and is formatted in the browser's locale and timezone, but
is stripped when Rivet converts conversation history to graph `chat-message[]` input.
Custom browser renderers can use `getUiGraphChatMessagePresentations(messages)` from
`@valerypopoff/rivet2-core/web-app-runtime` to render the local times and the
transition-only date separators without modifying Chat state. The timestamp
presentation for an assistant turn additionally exposes a browser-observed
`elapsedSincePreviousUserMessage` string when the closest preceding user turn has
a valid earlier timestamp. The React and hosted renderers append that string as a
second line in the message-time tooltip; it measures end-to-end browser time, not
only model inference time.
`runRivetWebAppAction(...)` repeats the projection for direct host calls, so
lifecycle hooks and `createProcessorOptions` receive only action-relevant state.
Unrelated form values and prior output state remain local to the web app.

Action execution is request-scoped rather than represented by one global pending
control. Different Button and Chat components can remain active independently,
while a second submission to the same pending component is ignored. If concurrent
Button actions write the same UI data key, the latest-started action owns that key;
disjoint state patches still apply, and a newer direct form edit prevents an older
action from overwriting it. Chat message keys are component-specific.

Web-app actions use the processor's early-output mode. If normal foreground
scheduling has completed and only managed Start Async Branch work remains,
`graphOutputsReady` releases the mapped Button/Chat result while the processor
continues Running. The terminal `graphFinish`/`done` events, resource cleanup, and
late async failures remain tied to `waitForRunCompletion()`. HTTP returns the JSON
action response at the early boundary. WebSocket publishes `action.completed` at
that boundary but retains the processor in its local active-run capacity until it
fully settles. The durable row is already terminal, so it is removed from lease
renewal at publication instead of being misclassified as a lost running lease.
It also defers `onRunFinished` until then, so a recorder attached through
`onProcessorPrepared` includes the async tail when the host persists it.
Request- or session-scoped abort forwarding also remains attached through that
full lifecycle, so returning the foreground result does not make the async tail
uncancellable.

Core graph processors provide the External Call function `setWebAppStatus`,
including desktop Node processors and nested graphs. The function receives the first
External Call argument, converts strings directly and other values to JSON/string
text, then reports it through normal `GraphProgress`; the shared normalizer caps the
visible message before transport. Web-app action processors reserve the name after
host options are applied, so the web-app behavior cannot be replaced accidentally.
Desktop preview receives the message through its local progress callback; hosted
WebSocket pages receive it as an `action.progress` event. HTTP actions retain the
same function for consistency, but cannot display intermediate status before the
response completes. Status is component-scoped, renders beneath its Button controls,
and is cleared by the shared interaction controller when the action finishes, fails,
is cancelled, or is interrupted. Ordinary graph runs may emit the same progress
event, but only a host with a web-app progress surface displays it. Other
host-supplied external functions are preserved, and no web-app-specific executor
marker is needed.

Persistent workflow state uses the built-in `Set Stored Value` and `Get Stored
Value` nodes. One controller belongs to the root graph run and is shared with
subgraphs and delegated tool graphs. It is read-through/write-through, loads a key
at most once per run, serializes same-key operations, and updates its synchronous
cache only after a successful backing-store write. The portable value contract is
strict JSON: `null`, booleans, finite numbers, strings, arrays, and plain objects.
Undefined values, functions, cycles, binary/media values, and malformed callback
results fail the node. Missing values remain distinct from stored `null` through
the Get node's `Found` output.

Web-app persistence defaults to the browser. For separate histories in an
embedded app, set `storageScope` on the iframe URL. The
[browser storage contract](studio-server/web-app-browser-storage.md) covers
key selection, migration and privacy. WebSocket RPC v2 reads individual Stored
Values on demand and commits changes in the same scope. HTTP and older WebSocket
clients send a scoped JSON snapshot and receive changed keys in `storagePatch`.
The browser merges the patch without replacing disjoint keys. Per-key action ordering advances only
after that merge is persisted, so a failed newer write cannot suppress an older
successful action that completes later. Storage never enters component UI
state, graph input mapping, or lifecycle-hook state projection.
The foreground result fixes the browser patch. Once the gateway starts committing
it, RPC v2 rejects further browser reads and writes. The client stops listening
for that action after completion, even if an async branch still runs. Keep
browser-backed Stored Value nodes on the foreground path. A host callback-backed
store writes through directly and supports async branches.

Hosts can provide `storedValueStore` to `runGraph(...)`, `createProcessor(...)`,
`runRivetWebAppAction(...)`, a web-app handler, or a WebSocket session. A
request-scoped store returned by `createProcessorOptions(context)` overrides a
static web-app store. Either host store overrides the browser snapshot. In
callback-backed mode Rivet sends no writes back to browser storage; switching modes
does not migrate or erase either store. Callback errors fail the action without a
fallback. Hosts own tenancy, authentication, namespacing, authorization, and
cross-request concurrency.

The editor's Browser executor supplies a snapshot-backed store directly. Its
internal Node executor sends the same snapshot over the request-scoped debugger
protocol, creates the store in the sidecar, and returns the changed-key patch before
the successful terminal result. External Remote Debugger sessions do not permit
editor-originated web-app actions, so they never receive a browser-storage bridge.

Inline and detached previews run Stored Value operations in the editor using
the same IndexedDB-backed persistence and per-key ordering. Detached Tauri
webviews can have isolated storage. Their temporary payload contains the UI
graph only. If localStorage is unavailable, the child requests the graph over
its token-scoped BroadcastChannel. The editor reads the action snapshot,
commits the patch, then returns only mapped UI state and an optional response
trace. Reserve the action's place in the shared write order before opening
IndexedDB so a slow first load cannot override a newer edit. An in-flight
inline action keeps its connection across temporary unmounts. A detached
window sends cancellation for pending actions before closing its channel.

Ordinary Browser, Node, core, and headless runs create a fresh memory controller for
every top-level run. Reusing a processor therefore does not retain values by itself;
only a browser or host store persists across runs. Frozen Set Stored Value replay
seeds the run cache for downstream nodes without repeating the durable write.

`getWebAppStorage` and `setWebAppStorage` are no longer built-in External Calls.
This is an intentional breaking change; existing workflows must use the dedicated
nodes.

### Parent calls from an iframe

An iframe opts in with `parentCalls: true` on `action.start` when the server
advertises `parent-call-v1`. Keep `callParent(method, params?)` on the
foreground path of the action.

1. The gateway sends `parent.request` on the socket that started the run.
2. The iframe sends `{ method, params }` to its immediate parent with
   `window.parent.postMessage` and transfers one port of a new `MessageChannel`.
   Omitted parameters become `null`.
3. The parent replies on `event.ports[0]`. The iframe forwards the first
   reply as `parent.response` with the original run and call IDs. An object
   containing an `error` field is still a result. Invalid replies and timeouts
   fail the External Call.

Each action allows 16 outstanding calls. Each call has a 30-second timeout
and a 512 KiB limit per JSON envelope. Replies also respect the server's
inbound frame limit. Bound shared-reference expansion before measuring bytes.
Abort, disconnect, access revocation and foreground completion close the
bridge. Keep parent messages out of the run journal. Reconnecting must never
repeat a parent operation, even if its result was lost.

The target origin is `*`. Neither user authentication nor `storageScope`
verifies the embedding site. Only send data suitable for any parent, and
treat replies as untrusted JSON. See the
[parent listener example](../packages/docs/docs/user-guide/embed-web-apps.md#reply-from-the-parent-page).
Use the [local iframe check](studio-server/development.md#check-callparent-against-local-studio-server)
to verify that a published workflow receives the reply across domains.

### Long-running WebSocket actions

HTTP actions remain the compatibility/default path. A host opts a rendered page
into resumable actions with:

```typescript
renderRivetWebAppHtml(uiGraph, {
  actionTransport: {
    type: 'websocket',
    socketPath: `/apps/${slug}/actions/ws`,
  },
  revisionKey,
});
```

The browser creates one socket per page, sends a random action `requestId`, and
receives a server-assigned `runId` plus monotonic event `sequence`. A reconnecting
page resumes with `{ runId, lastSequence }`; the gateway replays newer retained
events, even if the run finished before the first snapshot arrived. Run
attachment reads the journal, subscribes, then reads again to catch events
written between the first read and subscription. Repeating
the same request ID and component within the same owner scope reattaches to the
original run instead of starting the graph twice; reusing it for another component
is rejected as `request_id_conflict`. There is deliberately no silent
fallback from WebSocket to POST, because replaying a request through another
transport could duplicate side effects.

After acceptance, cancel by run ID. Between sending a start and receiving
acceptance, a browser with `cancel-request-v1` sends `action.cancelRequest`
immediately or on reconnect. It never repeats a cancelled start. The server
checks authorization and looks up the request within its owner scope. If local
setup is still pending, record cancellation and settle the reserved run before
preparing the processor. The lookup itself never creates a run.
Cancellation is best effort. An older host, a request still in flight on
another replica, or work that already finished may prevent cancellation.

The server advertises the JSON frame limit in `server.ready.maxMessageBytes`.
Measure the complete UTF-8 start message before sending. Older servers can
omit the field. The storage snapshot cap and binary transfer limits remain
separate. Only capabilities offered by both sides are enabled.

Each socket must first send `client.hello` with the exported protocol version. The
gateway closes missing or unsupported handshakes with WebSocket protocol error
code `1002`; idle clients that never finish the handshake are closed after the
configurable timeout. Only a valid hello receives `server.ready`; the generated
client waits for that acknowledgement before sending starts or resumes. Temporary
network/abnormal closes reconnect, while protocol, unsupported-data,
invalid-payload, policy, and oversized-message closes (`1002`, `1003`, `1007`,
`1008`, `1009`) are surfaced immediately because retrying the same rejected
connection cannot recover. For a locally detected protocol error, the browser
rejects pending actions immediately and closes with private code `4002`.
Browser scripts cannot send `1002`. A new action that opens a replacement
socket cancels the pending retry so it cannot reopen a revoked connection.
Reset reconnect backoff only after a valid `server.ready` message. This avoids
a tight retry loop when a proxy accepts and immediately drops the socket.
Relative HTTP paths are upgraded to `ws`/`wss`. Explicit `ws://` and
`wss://` endpoints retain their configured scheme.

The host must authenticate the upgrade and resolve the permitted immutable project
revision/UI graph before calling `gateway.handleConnection(socket, session)`.
`session.ownerScope` is the authorization boundary for start, resume, and cancel;
use a stable composite such as tenant, principal, app endpoint, and revision. It is
not an authentication token. Session processor options, context, datasets, project
references, telemetry, and lifecycle hooks remain request/connection scoped and use
the same `prepareRivetWebAppAction(...)` validation and mapping as HTTP actions.
The optional session `onProcessorPrepared(...)` hook is awaited after the actual
`GraphProcessor` is created and before `run()` or `onActionStart`. It receives the
processor, action context, client request ID, and server run ID so wrappers can
attach `ExecutionRecorder`, timing listeners, and other processor observers without
reimplementing the socket protocol. Hook failures prevent execution, report the
original exception through gateway `onError`, and expose only `action_unavailable`
to the browser. The gateway disposes the prepared action in this path, which
releases pre-run Remote Debugger attachments and other processor-owned transport
resources. Cancellation while the hook is pending follows the same cleanup path.

`onRunFinished(...)` and `onRunFailed(...)` are session-only terminal hooks for
recording/telemetry ownership. They preserve the exact action context, client request
ID, and server run ID received during `onProcessorPrepared(...)`, so hosts must key
recorders by `runId`, never by a component ID or mutable UI state. The successful hook
also receives the action result. The failed hook receives a terminal outcome of
`failed`, `cancelled`, or `interrupted`, plus the original error when available;
lease-recovery interruptions fall back to their persisted interruption message.
Rivet invokes at most one terminal hook only after the corresponding terminal event
is durably stored. Hook exceptions are reported through gateway `onError` and must not
change protocol state, graph execution, or the persisted terminal event.
Register terminal hooks before awaiting hosted `prepareAction(...)` or local
`onProcessorPrepared(...)`. The browser receives persisted cancellation immediately.
If preparation returns an action after cancellation, dispose it before execution
and finalize its recorder once. If preparation returns no action, there is no
action context for a terminal hook.

`createInMemoryRivetWebAppRunStore(...)` and
`createInMemoryRivetWebAppRunCoordinator(...)` are reference/local defaults. The
store survives socket and proxy disconnects, retains the accepted event plus bounded
recent event history, and prunes old completed runs. The coordinator lets several
gateways in one Node process forward events and cancellation. Neither survives a
process restart or coordinates separate replicas.

Production multi-instance hosts should implement `RivetWebAppRunStore` in their
database and `RivetWebAppRunCoordinator` over their internal message bus. The
coordinator routes cancellation to the `hostId` that owns the live processor and
publishes persisted events to reconnecting gateways. A reconnect may therefore land
on any replica: it replays durable events, subscribes to the owner, then performs a
second durable read to close the read/subscribe race. Event delivery may be
duplicated or reordered: the gateway de-duplicates by durable sequence and fills
sequence gaps from the run store before forwarding later events. Coordinator
subscriptions must be active before `subscribe(...)` resolves. A missing live owner
is not by itself a definitive coordinator failure because lease recovery may still
publish the terminal interruption.

The durable store is the authority for idempotency, event ordering, and ownership
leases. `createRun(...)` atomically reserves `(ownerScope, requestId)` and derives
`leaseExpiresAt` from `leaseDurationMs` using the store/database clock.
`appendEvent(...)` atomically verifies the unexpired `leaseId`, assigns the next
sequence, verifies the event's run/request identity, and appends the event. Run IDs
must also be globally unique independently of the `(ownerScope, requestId)`
idempotency key. Store reads must return detached snapshots so a caller cannot mutate
durable replay state. `renewRunLeases(...)` renews only the explicitly
listed active run IDs still owned by that lease and returns the IDs it renewed.
`interruptExpiredRuns(...)` atomically adds one `action.interrupted` terminal to
expired running rows; concurrent recovery workers must not both recover the same
row. `interruptRunsByLease(...)` is the graceful-shutdown equivalent for one process
incarnation. The gateway serializes its own event appends per run, so slower progress
persistence cannot overtake a later terminal event.
The in-memory store's `maxStoredRuns` is a hard process-wide bound. It prunes old
terminal runs first and rejects a new run when every retained slot is still active;
production wrappers should combine durable retention with wrapper-owned global and
per-principal quotas.
`hostId` is a unique routing identity for the current gateway process, while the
gateway-generated `leaseId` identifies that exact process incarnation. Neither must
survive a Deployment pod replacement. Active gateways renew only runs still present
in their processor map. All gateways periodically recover expired rows, and
`recoverInterruptedRuns()` is available for an explicit startup/operations sweep.
This turns a dead pod's rows into durable `action.interrupted` terminals without
knowing the old pod name. The recovering worker publishes that terminal under the
original run identity so an already reconnected browser settles. Rivet never moves or
pretends to resume the dead process's in-memory `GraphProcessor`.

Without a coordinator, cross-process live resume/cancel still fails explicitly as
`run_unavailable`; a durable store alone cannot reach a live processor. With both
adapters, sticky client-IP or WebSocket routing is unnecessary. The wrapper remains
responsible for implementing and operating the database and message-bus adapters.

The gateway validates resource-limit options at construction, limits message size
and active runs per owner scope, validates every protocol message, checks ownership
on resume/cancel, and shares the debugger's ping/pong heartbeat utility. Missing,
pruned, unauthorized, or process-orphaned run
handles receive the same `run_unavailable` rejection so the client settles instead
of waiting forever without disclosing whether another owner has that run ID. A cancel
that races with a stored terminal event replays the terminal result. `drain()` rejects
genuinely new starts while allowing existing runs to finish and idempotent request IDs
to reattach. A start whose durable run reservation races with draining is finalized
as interrupted and never reaches processor creation. The reservation retains its owner
scope until settlement, so that interruption is also published to clients already
reattached through another gateway. `dispose({ interrupt: true })`
marks unfinished stored runs owned by that gateway host as interrupted, broadcasts
that terminal state, requests processor abort without waiting for a slow node to
become cooperative, and closes every gateway-owned socket with service-restart code
`1012`. The interruption is fenced by this gateway's `leaseId`, so one draining
replica cannot terminate a sibling's runs. Plain `dispose()` also closes idle sockets
and releases their heartbeat timers while leaving already-started processors to their host's shutdown policy;
later connections are rejected with `1012`. The
optional `onError` callback is the observability sink for asynchronous store/replay/
terminal-persistence failures, and callback failures are isolated from transport
cleanup; resume or cancel lookup failures also close the affected socket with code
`1011`. Pre-accept infrastructure errors are exposed to the page only as
`action_unavailable`, while the original error goes to `onError`. If terminal
persistence fails after a run was accepted, attached clients receive `run_unavailable`
instead of remaining in a permanent running state. Hosts still own websocket origin
policy, authentication, global rate limits, deployment draining order, and any
durable-store retention policy.

Disposal is a lifecycle barrier for gateway-owned setup work. Once disposal begins,
queued start messages are rejected and `dispose(...)` waits for any durable run
reservation already crossing `createRun(...)` before interrupting its lease and
unregistering the coordinator. It also awaits an already-running lease-maintenance
pass; that pass stops after its current store call and cannot recover runs or invoke
lease-loss callbacks after disposal has begun. This ordering prevents a late durable
row or maintenance callback from escaping graceful shutdown.

The hosted renderer rebuilds its direct DOM presentation when action status or
progress changes. It captures and restores the focused text control, selection, and
internal scroll position across that render so progress reports do not interrupt a
user typing in another component.

Every renderer includes the shared `Reset app` control in the upper-left toolbar.
Reset is session-only: it aborts active actions, clears action errors/progress, and
restores the UI graph's initial state without changing the project or YAML. The
desktop editor preview keeps its interaction controller in an in-memory registry
keyed by open project and UI graph, so switching to another graph or UI graph does
not lose entered fields, outputs, chat messages, or an in-flight action. An action
started in that embedded preview keeps running while its renderer is temporarily
unmounted by workspace navigation; reopening the preview reattaches the same
controller and shows its progress or completed result. Explicit Abort, Reset,
page unload, deleting that UI graph, and closing the project still abort its action.
Detached previews and hosted pages own their own controller and therefore start a
fresh session when they are opened or reloaded.

The web app root owns scrolling. The component surface fills at least the
viewport and grows with its content so long pages keep the same 48px of
space below the last component as above the first. This layout is shared by
the builder preview and hosted pages in `UiGraphRendererStyles.ts`.

The Chat header uses the shared icon-only styling for its overflow, pins, and
search controls. Their hover and focus states change the icon color without
adding a button-shaped background, while all three controls keep larger hit
areas for reliable pointer and keyboard use. React preview and hosted DOM
rendering both consume this CSS from `UiGraphRendererStyles.ts`.

Chat bubbles keep Markdown blockquote text and its rule in the bubble foreground
color. Their sender-facing bottom corner is deliberately square: right for user
messages and left for assistant messages.

Text Input, Textarea, Chat composer, and Chat search controls also share an
explicit renderer-owned interaction style: hover uses the control hover
background, and focus uses a subtle foreground-mixed border with no outline or
box shadow. This prevents browser or host form-control focus styles from
creating different colors or weights across preview and hosted pages.

Output components use the shared renderer styles and have a responsive maximum
height with internal vertical scrolling, so large output values do not expand the
entire web-app page. The browser-runtime resize observer enables the native vertical
handle only when an expanded value exceeds that responsive cap, then bounds it from
one rendered content line through the value's natural rendered height. Both the
React preview and generated hosted client install the same observer; do not add
host-specific resize calculations.

`renderRivetWebAppHtml(...)` validates transport configuration at runtime as well as
through TypeScript: HTTP `actionPath` and WebSocket `socketPath` values must be
non-empty. This keeps JavaScript wrappers from publishing a page whose action runner
cannot connect.

HTTP and WebSocket web app actions check for an explicit User Input handler
or a connected debugger viewer when a prompt executes. Without either, the
node fails. Studio Server HTTP keeps the diagnostic in the server log and
returns its standard generic error. Isolated workers ask the owner process,
which tracks the [default debugger channel across replicas](studio-server/access-and-routing.md).
Register cancellation before the first check so a delayed reply cannot hold
a cancelled run or create a late prompt. Poll once a second only while waiting
for a debugger answer and fail if the last viewer leaves.

Graph-authored status uses the built-in **Report Progress** passthrough node. It
emits a normalized optional message and/or percentage through GraphProcessor,
subgraphs, recordings, Browser execution, Node execution, Remote Debugger, desktop
preview, and the hosted socket. Progress is presentation-only and is never a graph
output. Only the current execution can report progress or cancel other actions.
A late revision error from a cancelled action cannot open a reload dialog over
its replacement. Preview edits that remove an action or change its bindings
cancel it even when the same edit also changes output visibility or dropdown
state. Label-only edits keep it running.

The generated client aborts active HTTP fetches when the page unloads. WebSocket
actions instead detach on unload so the server run can continue. Automatic replay
covers temporary socket loss while the same page is alive; a full reload does not
currently restore the browser-side run handle unless the host adds its own run
discovery/session restoration. Detach releases browser-side promises and listeners
without sending cancellation. Returning from the browser's back/forward
cache recreates the transport and renders the current action state, clearing
stale busy controls. Explicit **Abort** uses the cancellation flow above.
Button actions keep their authored label and configured green
color while running, with reduced opacity, and show the shared circular running
indicator to its right. Revision mismatch remains a
terminal error and uses the existing
blocking reload modal. `runRivetWebAppAction(...)` prefers an explicit
`createProcessorOptions.abortSignal`, then falls back to the supplied Fetch
`Request.signal`. It forwards that source through an action-scoped signal and removes
the forwarding listener as soon as processor execution settles, so a wrapper may
safely reuse a longer-lived cancellation signal without retaining completed processors.
Wrappers that adapt Express requests should bridge their
disconnect/close event into that Fetch signal (or return an explicit signal) when
they want abandoned browser actions to stop the underlying graph run.
When browser navigation places a hosted page into the back/forward cache, `pagehide`
still detaches active actions and closes the page's socket. A persisted `pageshow`
creates a fresh transport while retaining the restored interaction state, so buttons
remain usable after browser back/forward restoration instead of targeting a disposed
WebSocket runner.

## Security

### Optional Chat response inspection

Chat response inspection is opt-in per component through
`allowResponseInspection`; the default is `false`. When disabled, the action
runner must not collect, transport, persist, or expose an `AgentResponseTrace`.
When enabled, HTTP results and protocol-v1 `action.completed` messages may add an
optional `responseTrace`. This is an additive v1 field: older clients ignore it,
and newer clients show **Trace unavailable** if an older host omits it. Clients
also ignore an invalid or future-version optional trace without discarding the
otherwise valid `action.completed` state patch.

Assistant messages store only an optional `responseTraceId`. Conversation
history conversion ignores that field, so trace metadata never enters later LLM
context. Each Chat component keeps its newest 100 validated traces separately
from messages in the same [browser storage scope](studio-server/web-app-browser-storage.md).
History changes prune unreferenced traces. A failed trace save leaves the reply
visible. Disabling response inspection strips earlier trace IDs from persisted
messages, removes the component's saved traces and prevents further trace saves.

The assistant-message menu order is **Open in reading view**, **Inspect
response**, **Remove message**. The shared accessible inspector groups metadata
into **Execution**, **Recovery behavior**, **Usage and cost**, and **Timing**,
then lists physical model, classifier and tool calls, plus profile decisions.
**Provider request retries** means a failed request was repeated; **Profile
fallbacks** means execution moved to the next configured LLM or classifier
profile. Core's renderer-independent `AgentResponseTracePresentation` supplies
the same named profile rows, safe failure categories/reasons, HTTP status,
timing, suspension/recovery/unreached labels and classifier receipts to the
React inspector, Run Activity and generated DOM inspector. Physical classifier
requests without receipts show **usage not reported** and **cost unknown**.
Health and configuration decisions stay separate from physical requests and do
not invent usage. Legacy v1 traces without `classifierRequestCount` derive it
from retained physical attempts; omitted-row counts remain visible. Classifier
invocation views omit chat-only rounds, tools, cache and reasoning metrics;
mixed response traces retain both families. Correlation identities remain in the portable
trace for runtime isolation, recordings, and retention, but the normal inspector
does not render opaque trace, graph, node, or process IDs. Both React and
generated hosted renderers must validate the portable trace before rendering it.

The trace duration ends when graph outputs are ready. If managed async branches
remain active, the trace reports that fact without delaying the foreground
response. The trace contract forbids prompts, messages, generated text,
reasoning, tool arguments/results, retrieved content, raw provider bodies,
headers, credentials, and raw errors.

Web apps are declarative: no project JavaScript or arbitrary HTML execution.
Markdown and rich content use the shared sanitization policy. Action routes should
be same-origin and wrapper-authenticated. Do not put credentials, request headers,
or secrets in UI-graph state, HTML payloads, cache keys, or lifecycle hooks.

After sanitized Chat Markdown is inserted, both renderer adapters call
`enhanceUiGraphChatJsonCodeBlocks(...)` from the narrow core web-app-runtime
export. It decorates only `pre > code.language-json` blocks with Rivet-created
Copy JSON and Download JSON buttons. Button markup can never come from authored
Markdown. Each action closes over that code element's decoded `textContent`, so
prose, fences, neighboring blocks, and later DOM controls are excluded without
parsing or reformatting JSON. The helper applies to ordinary user and assistant
messages; compact pinned previews retain their usual Markdown-text rendering.
Non-JSON fences and inline code are untouched. Downloads reuse
the Output component's application/json filename utility. The original Markdown
source remains the browser-persisted Chat message and is sent unchanged through
later history inputs.

Chat JSON cards preserve their full-width code area and their top-right controls.
The shared post-render helper measures each code panel after it is inserted and
adds a scrollbar class only when it overflows vertically. That class applies the
same 1em safe inset used by the regular Output component; short JSON cards keep
their original control position.

## Parity Tests

Core runtime-model tests define component/action semantics. Node client tests execute
the generated runtime in JSDOM. React tests cover app-specific editing/preview
behavior. Do not maintain two hand-written component interpreters or test parity by
matching similar source strings.
