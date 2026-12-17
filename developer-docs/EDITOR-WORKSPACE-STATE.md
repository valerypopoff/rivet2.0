# Editor Workspace State

Canonical ownership guide for project tabs, graph/resource navigation, and hosted
workspace transitions. Detailed historical behavior remains in
[`APP-ARCHITECTURE.md`](./APP-ARCHITECTURE.md).

## Workspace Target

[`projectWorkspaceTarget.ts`](../packages/app/src/domain/workspace/projectWorkspaceTarget.ts)
defines the only valid selected workspace resource: `graph` with a
`GraphViewContext`, `nodeLibrary`, or `uiGraph` with a `uiGraphId`.

Do not add parallel resource-open booleans. Use
`getProjectWorkspaceTargetCapabilities(...)` for run/canvas/resource policy and
`getProjectWorkspaceLeavePolicy(...)` before transitioning away.

[`workspaceTarget.ts`](../packages/app/src/state/workspaceTarget.ts) stores the
target per open project. Graph viewport state remains graph-owned; Node library
viewport state is separate session state. UI graphs own their declarative editor
state. Closing a project clears every target/resource session entry for that id.
Always validate a stored target against current project content before rendering
it: project replacement and graph deletion can invalidate a graph view (including
a subgraph whose caller was removed or retargeted) without a normal workspace
transition.

## Transitions

### Confirmed saves and hosted copies

`IOProvider.saveProjectData` accepts the historical string/cancel result or a
metadata-only `CreatedProjectSave` result. Desktop/browser Save As and same-ID
saves retain their existing behavior. A hosted save that allocates a different
identity returns `created-project`; it is not an in-place save acknowledgement.

The workspace leaves the source tab's path, revision binding, datasets, dirty
baseline and execution owner unchanged. It opens the confirmed copy through
`useWorkspaceHostOpenProject`, which checks the expected project ID before
committing deferred datasets/snapshots. Auto-open requires the initiating binding
lifetime, path and navigation intent to remain current. A late result after a
switch, close/reopen or rebind reports the saved path with an explicit Open copy
action instead of stealing focus. A replaced path is rejected before hydration.
The copy's normal guarded load establishes its clean baseline and revision state.

Saving a copy remains successful if opening or notifying the host fails. The
`createdCopy` host event describes the new identity and never marks the source
clean. Save deduplication remains per workspace/project; a second save is not
used to conceal an uncertain first write.

- [`useWorkspaceTransitions.ts`](../packages/app/src/hooks/useWorkspaceTransitions.ts)
  is the transition coordinator.
- [`useProjectWorkspaceTarget.ts`](../packages/app/src/hooks/useProjectWorkspaceTarget.ts)
  is the component-facing target API.
- [`useLoadGraph.ts`](../packages/app/src/hooks/useLoadGraph.ts) loads an explicit
  graph target and must override resource restoration.

Persist graph coordinates only when leaving a graph. Never serialize Node library
or UI-graph viewport coordinates into the previously active graph.

`projectEditorStateByProjectIdState` keys navigation and canvas positions by
immutable project ID, then graph ID. It is captured with project/graph content in
the coherent browser checkpoint described below, not in an independent synchronous
`sessionStorage` record. `lastCanvasPositionByGraphState` remains a read-only
compatibility fallback for pre-existing browser state; new editor synchronization
must not write or repopulate it. The app shell snapshots the active graph viewport;
Node library and UI-graph canvases reuse the persisted graph snapshot instead of
overwriting it. Hidden visibility requests a flush while the document is alive.
Non-bfcache `pagehide` also requests a flush, but asynchronous work at that point
cannot guarantee completion after the document closes.
Closing a project tab is not project deletion: the project-scoped editor entry must
survive so reopening the same project restores its graph and viewport. The workspace
host snapshots the active tab, performs all tab/snapshot/context cleanup, and only
then flushes the grouped `project` store. The final flush must durably contain both
the retained editor state and the removed tab metadata; flushing before cleanup can
recover a contradictory stale-open tab after an immediate reload.

The last loaded `projectState` and `graphState` deliberately survive tab closure,
but they no longer own a live viewport. Every snapshot write therefore requires an
open tab and a graph workspace. Background synchronization, pagehide checkpointing,
and project transitions must ignore closed projects so an empty-workspace startup
cannot overwrite the retained viewport with the runtime canvas default.

### Project activation and content replacement

`useSyncCurrentStateIntoOpenedProjects` is shared by standalone and hosted
editors; no hosted source replacement is needed. Hosted `openedProjectSync`
policy uses explicit-tab ownership, path-derived labels (except virtual replay
paths) and a cache-pruning observer. The editor synchronizes live tab metadata,
keeps Browser/Node/debugger choices per tab and repairs old persisted registries
through `reconcileOpenedProjectRegistry`. Recovery preserves bundle membership,
prefers a file-backed duplicate, keeps valid snapshots, repairs missing/damaged
snapshots from valid legacy embedded projects and removes unrecoverable orphans.
It never marks recovered edits clean. Closed active tabs cannot be recreated from
the retained scratch project or old loaded path, but an explicit reopen is valid.
Disabling synchronization for a loading placeholder disables all these writes
and cache notifications. The default standalone scratch-tab policy is unchanged.
Executor metadata is resolved from the active project's own live session at the
synchronization write, never from a previous render's tab or passive bundle
observer. Legacy recovery of a still-loaded file with missing tab metadata keeps
its loaded path; clearing that path is reserved for a genuinely closed workspace.
The close-suppression observer starts with the rendered tab IDs, so a closure
before its first effect (or while a loading placeholder disables it) cannot be
mistaken for legacy recovery. Registry recovery treats project IDs as opaque
keys, including `constructor` and `__proto__`; it uses a Map while reconciling and
creates ordinary own properties for serialized metadata/snapshots.

[`useActivateOpenedProject.ts`](../packages/app/src/hooks/useActivateOpenedProject.ts)
owns activation of an existing tab. Selecting an already-active project does not
reload bytes or reset its saved digest. Selecting another open tab prefers its
validated in-memory snapshot and retains unsaved edits, payloads and baseline.
An explicit graph selection may change its workspace target; it is not a project
reload. During opening, a clean content baseline comes from a successful initial
load or explicit authoritative replacement, not ordinary tab activation. Save
separately records the baseline for the snapshot actually written.

[`projectActivationCoordinator.ts`](../packages/app/src/utils/projectActivationCoordinator.ts)
supersedes the previous selection and aborts its preparation. Preparation does not
hold a serial activation lock: a stalled read cannot block a newer editor-tab
selection. A request generation and the tab's current identity/path are checked
before publishing prepared state. The coordinator defaults to a 60-second deadline;
native file-picker interaction is instead untimed, but its result is still fenced
against newer selections. Providers that cannot abort must not commit late results.

Workspace-group persistence delegates serialization directly to the coherent
recovery envelope. Hybrid storage must not first stringify the `project` group:
the recovery backend ignores that argument and captures all groups in the same
JS turn, so a preliminary pass only duplicates serialization of every open tab.
Other storage backends still receive their normal serialized group. Envelope
validation, backend-generation fencing and durable read-back verification remain
unchanged; this optimization does not defer capture or weaken recovery guarantees.
The hosted bridge has an additional command-ordering layer; see
[Editor Bridge](./studio-server/editor-bridge.md#message-flow).

Provider dataset imports and revision acceptance use optional deferred, guarded
commit hooks; fetching/deserializing alone must not change the live owner. The
workspace transition publishes project, graph, payload authority, path, tab and
baseline synchronously before derived cache hydration. Cache failure does not undo
a successful open. Close fallback shares the activation owner and skips failed
candidates without activating a closed or renamed tab.

Graph command history, Redo and recoverable-wire pools are project-scoped even
when cloned projects reuse graph IDs. Ordinary activation preserves them; an
authoritative reload clears the replaced project's history and advances its node
editor content generation. See [editor sessions](./MONACO-EDITOR-SURFACES.md#node-settings-ownership).

## Project Strip

[`ProjectSelector.tsx`](../packages/app/src/components/ProjectSelector.tsx) is the
strip shell. `ProjectTabRow`, `ProjectFileMenu`, `GraphTopBarControls`, and
`WindowsWindowControls` own their individual surfaces.

[`projectSelectorModel.ts`](../packages/app/src/components/projectSelector/projectSelectorModel.ts)
owns active/preview/unsaved tab presentation and OS-specific visibility policy.
Keep display-name and platform decisions out of JSX. Dirty state remains a
project-id keyed app/session concern and is not project YAML.
Dirty detection compares complete project content with its saved digest even
when the active canvas is an empty placeholder after graph deletion. The
placeholder is excluded from the save snapshot, so deletion immediately marks
the project dirty. `useDeleteGraphs()` only replaces the canvas when the deleted
graph was active; deleting another graph preserves the active canvas and any
unsaved edits there. `replaceProjectGraphs(...)` owns normal graph-collection
writes and Graph Builder history publication: it clears `metadata.mainGraphId`
when that graph no longer exists, reconciles graph-bound web-app actions, and
lets undo/redo restore a valid Main Graph setting.
`useDeleteGraphs()` is the deletion boundary for both individual graphs and
folders. It blocks removal of a graph that is executing and atomically removes
its frozen outputs, recoverable connections, legacy viewport cache, persisted
editor navigation/viewport entries, and invalid workspace target. When the
active project contains a surviving static caller or a web-app Button/Chat
action targeting a graph, deletion is also blocked; remove or retarget that
reference first. Dynamic Call Graph inputs remain valid after any graph is
removed, so they are deliberately diagnostic-only and do not block deletion. A
multi-graph folder deletion may remove references that stay entirely inside the
deleted set. When the
active graph is deleted, its blank placeholder has an empty navigation stack;
the deleted graph can never remain selected through session state. Graph
navigation deliberately skips history entries whose graph has since been
deleted, and persistence remaps the selected surviving entry rather than merely
clamping its old array index, so Back/Forward and reopening cannot target the
wrong graph after a deletion.

## Graph Tree And Resources

[`GraphList.tsx`](../packages/app/src/components/GraphList.tsx) is a shell around
`GraphListHeader`, `useGraphListPresentation`, `UiGraphResourceSection`,
`GraphListContextMenus`, `GraphListDialogs`, and `useUiGraphOperations`.

Folder icons and graph-count badges use first-line baseline alignment with
small optical offsets in `GraphList.tsx`; wrapped folder names must not move
these marks to the middle of the entire label. The folder badge adjustment is
scoped to folder rows, not the shared Node library counter.

Node library and web apps are project resources, not executable graphs. Main graph,
graph history, and graph execution must not treat them as graphs. The graph-list
reachability diagnostic treats valid Button and Chat action targets as additional
entry points, but never treats a web app itself as a graph.
Web-app resource rows use the graph tree's shrink-and-ellipsis label contract, so a
long app name stays inside the left panel while its full accessible button name is
preserved. The resource section keeps the same breathing room before the Graphs
section as the project header uses before Web Apps. When a project has no web apps,
the empty Web Apps section and its `New web app` row stay hidden; `GraphListHeader`
instead exposes `Create web app` after `Node library`. It calls the same
`useUiGraphOperations.createUiGraph()` path, so the new app is opened and the normal
Web Apps resource section appears immediately on the resulting project update.

## Hosted Workspace

Hosted wrappers use `RivetWorkspaceHost`; they must not mutate Jotai atoms. The host
API owns open/replace/close, clean baselines, path moves, metadata changes, compare
sessions, transient tab UI, and opening placeholders. Wrapper-owned persistence or
publication remains outside the app.

Path and title are mutable metadata; they cannot replace the immutable project
identity used for an in-place hosted save. A rename/move updates the binding and
preserves unsaved graph edits. A saved-content revision requires the explicit
Reload/Keep mine workflow. Evaluation-library revisions use their own store and
notifications, never the open project's content revision. See
[Hosted Contracts](./HOSTED-WEB-APP-CONTRACTS.md) for asynchronous save completion,
revision acknowledgement and stale-path conflicts, and the
[refactor UI scenarios](./REFACTOR-BASELINE.md#ui-acceptance-scenarios) for two-window
and inactive-tab checks.

The Studio Server dashboard persists its own sidebar selection separately from
App's tab/content recovery. Reloading restores both without saving projects to
the server or replacing recovered unsaved snapshots. See
[hosted reload persistence](./studio-server/editor-bridge.md#reload-persistence).

## Browser recovery

[`workspaceRecovery.ts`](../packages/app/src/state/storage/workspaceRecovery.ts)
wraps the default or injected `AsyncStorageBackend`. The `project`, `graph` and
`graphBuilder` groups are captured together into one version-1 envelope under
`workspace-recovery/v1/<document>/<writer>`. This includes active content, inactive
tab snapshots, payloads, saved baselines and editor navigation from the same
capture. General preferences, project-context values and the shared Evaluation
library retain their separate storage owners; recovery is not a server backup.

Each browser document has its own writer key. `sessionStorage` stores only the
latest committed checkpoint reference. Reload reads that checkpoint into a new
writer namespace; a duplicated tab may inherit the reference but cannot overwrite
the original tab's recovery. A checkpoint is published only after the backend
write and read-back verification succeed. IndexedDB writes await transaction
completion, not merely a successful `put` request. An older completion cannot
acknowledge newer pending edits. Reconfiguration captures the backend of queued
work and prevents retired owners from publishing a new recovery selection.

Legacy records are validated, imported into one envelope, committed and read back
before the editor mounts; originals are retained. A selected missing, malformed or
inaccessible checkpoint is never silently replaced by clean defaults or unrelated
legacy fragments. Interrupted imports remain retryable. Retained checkpoints are
available through the chooser when bootstrap is blocked; explicitly starting empty
also preserves the old evidence.

[`hybridStorage.ts`](../packages/app/src/state/storage/hybridStorage.ts) propagates
explicit flush failures and keeps subsequent writes retryable. Background errors
are handled without repeated recovery toasts. Browser recovery and project Save
have distinct acknowledgements: a confirmed provider write can succeed while a
later checkpoint fails, and unsaved edits can be checkpointed without being saved
to their project. Download-only browser providers cannot confirm a durable file
write and do not mark a project clean merely because a download was initiated.

When the browser omits `indexedDB` or exposes it as `undefined`, the editor
starts with memory-only storage. If the getter throws, keep the persistent
backend so recovery can retry access to existing workspaces.

[`WorkspaceRecoveryStatus.tsx`](../packages/app/src/components/WorkspaceRecoveryStatus.tsx)
renders nothing for healthy or pending checkpoints. Live failures retry the latest
in-memory state automatically (250 ms, 1 s, 2.5 s, then 30 s), with earlier retries
on focus, online or visible events. After three unsuccessful retries, an actionable
warning appears only while unsaved work is at risk; memory-only storage shows Save
instructions rather than disabled controls. Bootstrap retries transient IO twice,
then offers Retry loading or retained-workspace selection; invalid authority needs
an explicit choice. The unload warning applies only to unsaved work without
confirmed reload recovery. Neither `pagehide` nor successful initiation of a write
is proof of durability.

Grouped browser writes normally debounce for one second of idle time. Continuous
editing cannot postpone checkpoints indefinitely: a five-second maximum wait
also schedules a write during a busy burst (or the configured debounce interval,
if longer). This bounds scheduling, not backend IO completion. The final trailing
edit still gets its idle-time checkpoint; explicit flushes cancel pending timers.
`hybridStorage.test.ts` uses a fake clock to verify both the busy-burst checkpoint
and the final trailing edit without relying on unload events.

The default `BrowserStaticDataStore` is a derived document-local memory cache.
Legacy `rivet_static_data` is read only during compatibility bootstrap, never
cleared or rewritten. New payload authority lives in the checkpoint and project
file. Cache hydration is revision-fenced and must not overwrite newer edits;
injected provider interfaces remain supported.

## Tests

Execution display state has one typed capture/restore declaration in
`hooks/projectExecutionSnapshotBindings.ts`, consumed by
`useProjectExecutionSnapshots`. Optional fields from older snapshots restore
their existing empty defaults. Large stored data retains object identity across
tab switches. This is an in-memory display projection, not workspace recovery
authority. Node and graph event normalization/merging are shared with active
execution hooks; selection and preloading remain adapter policy. The active and
inactive adapters use the same configured per-node payload-retention limit,
captured by the local, remote or bundle event owner. Eviction retains invocation
metadata but releases payload/history refs and their round-page selections.
The retention window also applies to late partial/terminal/round-history
updates and history-first invocations. Late metadata remains observable, but
already evicted payloads cannot be resurrected. Round-history invocation creation
uses the shared node transition; it does not maintain a separate retention path.
Model/profile/tool diagnostic-first invocations follow that same transition.
Their trace-merging helper owns only trace identity and event merging, not a
second invocation-creation path. Diagnostic arrival before `nodeStart` must
release evicted payload refs and round selections in both storage adapters;
late diagnostics remain observational metadata without restoring payloads.
Clearing older snapshots without round-page selection state restores the empty
selection default at that event boundary.
Inactive snapshots can receive called-project terminal events before activation
restores their defaults. Prompt cleanup must therefore treat a missing legacy
`userInputQuestions` field as empty at that event boundary as well. Child
activity stays observable without writing child node data over the caller.

Prefer pure transition/presentation tests for target restoration, tab labels,
capabilities, and leave policy. Source parsing is not an acceptable substitute for
workspace behavior. Storage, activation, save and editor-session owners have
deterministic unit/component tests. Use real-browser tests for IndexedDB
transactions, two pages sharing one origin, reload, focus and iframe event delivery;
separate browser contexts cannot prove same-origin recovery isolation.

`project-tree-activation.spec.ts`, `project-preview-mode.spec.ts` and
`dashboard-save-button.spec.ts` cover hosted activation, recovery and save seams.
The node-editor ownership/lifecycle specs cover cloned IDs and immediate edits.
See [Development](./studio-server/development.md#node-settings-ownership-regressions)
for focused commands and evidence limits.
