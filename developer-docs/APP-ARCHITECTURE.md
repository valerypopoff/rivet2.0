# Editor architecture

The desktop and Studio Server editors share [RivetApp](../packages/app/src/components/RivetApp.tsx).
The host supplies platform capabilities, storage and execution services. Use
this page to find the owner of a change, then follow the linked contract for
the details and tests.

| Concern | Owner |
| --- | --- |
| Open, close, save, recover and switch projects | [Workspace transitions](EDITOR-WORKSPACE-STATE.md) |
| Node gestures, wires, selection, buses and viewport | [Canvas interactions](CANVAS-INTERACTIONS.md) |
| Settings panels, buffers, languages and JSON preview | [Monaco and editor surfaces](MONACO-EDITOR-SURFACES.md) |
| Executor choice, cancellation and snapshots | [Execution coordination](EXECUTION-COORDINATION.md) and [data flow](EXECUTION-DATA-FLOW.md) |
| Hosted embedding and web apps | [Host contracts](HOSTED-WEB-APP-CONTRACTS.md) and [Studio Server bridge](studio-server/editor-bridge.md) |
| Local and portable multi-project files | [Project bundles](studio-server/project-bundles.md#desktop-opening-and-execution) |
| Node previews, fullscreen navigation, search and copy | [Output rendering](#output-rendering) |
| Plugin loading and node registration | [Plugin system](PLUGIN-SYSTEM.md) |
| AI-assisted edits | [Authoring](AI-ASSISTED-PROJECT-AUTHORING.md) and [Graph Builder](GRAPH-BUILDER-DOMAIN.md) |

## Shell and workspaces

`ProjectSelector` and `OverlayTabs` stay mounted without an open project.
Project-independent tools such as Prompt Designer, [Evaluations](EVALUATIONS.md)
and Data Studio still work there. In Canvas mode, `ActionBar` runs the current
or main graph. `StatusBar` shows runtime, aggregate cost and the
[Run Activity drawer](RUN-ACTIVITY.md). A background project can own a run
while a different workspace is visible.

- Create a blank project in a new tab with no inherited path. Seed **Main graph**
  and `mainGraphId`. `projectsState` holds tab metadata. The open-project
  projections and `openedGraph` fallback do not own the current editor view.
- Commit the active graph before capturing project content. Track dirty state
  against the saved content digest. Derived plugin lists and transient views
  must not mark a freshly opened document dirty. Confirm before discarding
  edits. Hosts acknowledge the exact saved snapshot through
  `RivetWorkspaceHost.markCurrentProjectClean` after a successful write.
- Use [keyboardShortcutMatcher](../packages/app/src/utils/keyboardShortcutMatcher.ts)
  for semantic and physical letter shortcuts. Respect text input, IME,
  modal and comparison focus. A graph context menu must preserve the intended
  target and selection even if focus moves.
- Use `wrapAsync` for simple UI handlers and `useHandledMutation` for routine
  mutations. Reserve `onMutate` for pre-request work and `onSuccess` for
  confirmed completion. Keep rollback and cleanup beside multi-step changes
  to the workspace or executor.

### Settings

[Rivet settings](../packages/app/src/components/SettingsModal.tsx) owns
application preferences. Register pages in [SettingsPages](../packages/app/src/components/settings/SettingsPages.tsx).
Plugin installation belongs to **Plugins**, loaded plugin configuration and
retry to **Plugins settings**. **Graphs** owns tree preferences and **UI**
owns presentation. Keep project-specific settings on the project.

Persist user-entered provider credentials through the settings member of
`recoil-persist`. Resolve environment credentials into a runtime copy.
`getLLMChatV2ApiKeyEnvVarNames` scans inline nodes, detached profiles and
library sources so local and remote runs can request the needed names.
See [LLM Chat](LLM-CHAT-V2-CONTRACT.md) and [Decision AI](CLASSIFIER-NODES.md)
for provider, pricing, fallback and failure behavior.

Use the shared `AppModalHeader`, page navigation and scrollable content
container. Keep actions reachable on short windows. Validate numeric fields
before persisting them since empty inputs produce `NaN`. Check [setup](../packages/docs/docs/getting-started/setup.md)
when changing the first-run experience.

## Project resources

`LeftSidebar` hosts `GraphList`. The top bar toggles the rail. Its width is a
user preference. Route resource changes through the workspace transition
layer so each project retains its view, history and unsaved graph edits.

### Comparison

[Comparison and merge](studio-server/project-bundles.md#comparing-bundles)
use pinned reference documents. Render a removed graph as a read-only
`comparisonReference` target. Exclude the placeholder from execution, save,
dirty checks and recovery. Older-only host documents have reserved
`bundle-comparison:` identities. Leaving comparison restores an authored view.

Use [ComparisonNode](../packages/app/src/components/nodeCanvas/ComparisonNode.tsx)
for deleted nodes and separate `reference:` port measurements for deleted
wires. Inspectors read the original values. Suspend canvas shortcuts while
the inspector owns focus so copying text cannot modify the live graph.

### Node library

Open the project-level library through [useOpenNodeLibrary](../packages/app/src/hooks/useOpenNodeLibrary.ts).
It commits the active graph before switching targets. `NodeLibraryBuilder`
must route inline edits through the library command context. A linked
`nodePrefabInstance` derives its definition from the project's source,
including for search and reference counts. Preserve instance identity when
the source changes. See [save and history checks](studio-server/development.md#library-history-and-save-integrity).

### Web app authoring

With no UI graphs, the graph-list header exposes **Create web app**. Once
created, the **Web Apps** section owns these resources. Go To indexes names,
descriptions and component text. [UiGraphBuilder](../packages/app/src/components/UiGraphBuilder.tsx)
edits a declarative UI graph. The settings cards and preview share component
selection by ID. Clear selection on context changes, deletion or outside
click. Palette activation and drag-and-drop must produce the same component.

- Store mappings on the component when creating a button. Core reconciles
  boundary edits at project persistence, preserving valid fan-out and the
  unaffected side of a binding. Opening the builder must not edit a project.
  Keep missing saved keys visible for repair. Multiple buttons may write the
  same key, so flag duplicates as advisory.
- A Chat component selects distinct inputs for the message and history, plus
  a response output. Both renderers sanitize Markdown before enhancing fenced
  JSON with copy and download controls. Preserve the decoded code text.
- The shared interaction controller owns Output collapse and expansion.
  Render large JSON incrementally without splitting Unicode characters or
  truncating copy and download content. Keep preview layout and keyboard
  behavior consistent with the generated client.
- Detached preview windows bootstrap from local storage with a
  `BroadcastChannel` fallback. Scope each action to its UI graph. Abort
  outstanding interactions on replacement, unload or unmount.

Web-app editor runs pass `returnWhenGraphOutputsReady` through the shared
`EditorGraphRunOptions`. Local execution returns the foreground output when core
emits that boundary but keeps the processor registered, its abort listener
attached, recording open, and execution chrome Running until
`waitForRunCompletion()` settles. Remote execution resolves only the requesting
web-app action on `graphOutputsReady`; it keeps request routing alive until
`done`, `abort`, or `error`, but closes the response-bound browser-storage patch
callback at the early boundary because the returned action result can no longer
be amended. Terminal messages also release response-trace request bookkeeping
when the trace was already delivered at that early boundary. The remote app
executor snapshots foreground browser-backed Stored
Value changes before broadcasting `graphOutputsReady`, with root `graphFinish`
as the fallback when there is no early boundary. Persistent writes from a later
async branch require a host-backed stored-value store. Ordinary manual editor
runs do not opt into the early-result contract.

For transport, storage and cancellation, see [web app contracts](HOSTED-WEB-APP-CONTRACTS.md#declarative-web-apps).
For anonymous access and data visibility, see [published web apps](studio-server/workflow-publication.md#web-app-publish-flow).
The documentation demo has a separate [promo host](PROMO-DEMO-HOST.md).

## Graph editor

[GraphBuilder](../packages/app/src/components/GraphBuilder.tsx) composes
[NodeCanvas](../packages/app/src/components/NodeCanvas.tsx), the node editor,
navigation, execution selection and graph-level overlays. The canvas owns
event and rendering coordination. Keep mutations inside commands so edits,
undo, comparison and linked library instances see the same graph.

### Canvas responsibilities

| Change | Constraint |
| --- | --- |
| Add a node body | Register the app descriptor. Route writes through the active edit context. Keep core defaults usable without the editor. |
| Add node chrome | Keep type icons, freeze indicators, warnings and split-run state independent of the title, port geometry and drag handles. |
| Change port order | Keep Subgraph order local to the instance. Use the explicit variadic reorder policy for numbered ports and preserve attached wires. |
| Change keyboard or pointer behavior | Reuse the [gesture owners](CANVAS-INTERACTIONS.md). Respect editing surfaces and the current workspace. |
| Add an overlay | Use canvas coordinates for graph content and viewport coordinates for portaled UI. Passive layers must let pointer events through. |
| Edit a graph with AI | Prepare changes on the [virtual workspace](GRAPH-BUILDER-DOMAIN.md), validate them and commit through history. |

### Viewport and search

Current performance-oriented hook boundaries now carry explicit contracts:

- `useNodeCanvasInteractions` owns pan/zoom/selection input and canvas-position persistence; viewport visibility reacts directly to `canvasPositionState` instead of a separate motion-settle state
- `useVisibleCanvasNodes` returns explicit visible, near-viewport, and heavy-content node id sets; medium-graph node shells stay mounted offscreen while expensive body/output rendering is reserved for nearby or pinned nodes. It keeps snapshot identity stable when those memberships are unchanged, so ordinary pan ticks that stay within the current padded culling window do not re-render the node scene.
- `useRenderableWires` owns static wire filtering against the live viewport using conservative curve/bend bounds; active drag wires still bypass static filtering. See [connection visibility](CANVAS-INTERACTIONS.md#connection-visibility-during-panzoom).
- `useWireDragScrolling` updates `canvasPositionState` directly during edge auto-scroll so the same live visibility path handles newly revealed drag targets

`Ctrl/Cmd+F` graph search is a project-wide node search, but it stays intentionally separate from `Ctrl/Cmd+P` Go To search:

- `searchingGraphState` owns the graph-search lifecycle, panel visibility, query, ordered project-wide matches, result scroll position, and the last focused match index
- `useSearchGraph` builds separate graph-level search entries from graph names plus node-level entries from every project graph's node title, description, id, node type label, and node content from code-editor-style fields plus explicitly searchable editor fields; project graph snapshots are deduped by graph metadata id with the project record key as a fallback so the current live graph wins over stale saved copies, then search runs against the whole query string first and falls back to separate-word matching only when no exact whole-query matches exist
- graph-search node content deliberately comes from the node's synchronous `code` editor definitions and editor definitions that set `includeInGraphSearch`, not from whole-node data serialization; this keeps searchable content focused on large user-authored fields such as Code source, Text content, HTTP headers/body, Expression bodies, prompt/code editors, and intentional small identifiers such as Get/Set Global variable IDs while avoiding noisy default toggles, dropdown values, retry settings, booleans, and numeric settings. Async editor loaders are ignored and their promises are handled because graph search has no inspector UI context and must not surface provider/dataset/MCP editor-loading failures as global toasts.
- generated node IDs are searchable only for deliberate longer queries, not short one- or two-character searches, so random IDs do not make otherwise irrelevant nodes appear in the graph search panel
- [`packages/app/src/hooks/graphSearch.ts`](../packages/app/src/hooks/graphSearch.ts) owns result metadata, field-aware match-location classification (`graph name`, `node name`, `node description`, `node type`, `node content`), non-overlapping occurrence counts for the active exact or fallback query terms, content-context snippet extraction, aggregate search statistics, and grouping by graph for the search panel; graph-name hits can produce graph groups even when a graph has no nodes, node type is shown as muted top-right metadata in each node result row rather than in the graph header, and snippets are shown only when the same node-data/content field itself satisfies the active exact or fallback search mode
- graph search styling uses the lightweight `searchMatch` node presentation state for passive matches only while the graph-search panel is open; soft-closing the panel preserves query/results/scroll state but removes canvas match highlights until search is visible again. Clicking a result uses normal `selectedNodesState` selection so the focused node keeps the standard selected-node border
- `GraphList` exposes graph search as a left-panel action above `Project settings`; it is an action button rather than a selectable workspace tab, so opening search returns overlay state to Canvas while using the same `searchingGraphState` path as `Ctrl/Cmd+F`
- `NavigationBar` owns the graph-search panel: the panel appears centered in the top action row at 30vw, focuses the lighter search input whenever search opens or an already-open search receives `Ctrl/Cmd+F` again, uses background-only input focus styling, stays as an input-only search bar until matches exist, keeps the previous visible results while a changed query is being recomputed so the result area does not flash empty between keystrokes, keeps the panel open when the user erases the search field, shows the total occurrence count and unique graph count above results, discloses when results come from separate-word fallback matching, then persists a draggable bottom-edge max height in `graphSearchPanelHeightState` with an invisible resize edge so short result lists can stay shorter, groups graph sections headed as `Graph <name>` with a lightweight `Graph` label and only the graph name emphasized, handles graph-title open actions, uses the shared `Tooltip` for graph-search close/open hints, rounded result-row blocks with extra vertical spacing and primary-outline hover/focus feedback, renders each node-result item with the same default two-surface palette as canvas nodes (`var(--node-color-0)` header and `var(--node-body-bg)` content), aligns search result node-title text with standard node-header title color and snippet text with standard node-body content color, keeps long-line-safe snippet wrapping, soft-dismisses on outside click/Escape/workspace switches without clearing query, matches, selection, or result scroll position, restores the saved result scroll position only when the panel opens/refocuses or the query changes so active wheel scrolling is not opposed by a repeated `scrollTop` write-back, and only clears graph-search state when the close button is clicked
- graph-search panel resize math lives in [`graphSearchPanelModel.ts`](../packages/app/src/components/graphSearch/graphSearchPanelModel.ts) so the min/max height policy is testable without rendering `NavigationBar`
- Graph-tree folder rows are not outside-click dismissal targets for graph search: clicking a folder's icon, name or nested row to fold/unfold it (including Ctrl/Cmd-click bulk toggling) keeps the current search panel and query visible. `NavigationBar` recognizes the existing `.graph-item[data-contextmenutype="graph-folder"]` row boundary; it must not exempt the whole tree, because selecting an actual graph or clicking the canvas still soft-dismisses search. No pointer propagation or tree focus behavior is changed. `hosted-editor-search-shortcuts.spec.ts` covers these interactions, query retention on soft dismissal, Escape and the explicit close button's query reset.
- The search-shortcut browser fixture supplies its seeded project's authoritative tree and intercepts all other root `/api/` paths locally, so CI does not depend on ambient library contents or send accidental writes to an existing server. Keep this isolation scoped to API URL pathnames rather than a broad substring glob that also captures Vite source-module imports. The regression checks visible result text and Ctrl/Cmd+F refocusing after folder interactions, not just whether an input remains mounted. `hosted-editor-search-shortcuts.spec.ts` runs in the existing balanced editor CI shards; it does not require a separate browser-test lane.
- clicking a graph-search result row opens the result's graph, centers the target node horizontally in the viewport and vertically in the visible area below the search panel at a gentler zoom than the older single-node focus path, and selects the node; clicking a graph title opens that graph without forcing a node focus; the panel remains open until the user explicitly closes it

`useDraggingNode` now owns more than a thin `@dnd-kit` bridge. It is the drag-session state machine for node moves and `Alt`-drag duplication:

- initial duplicate intent is captured from the node drag handle rather than inferred from `DragStartEvent`
- live `Alt` press/release during a drag switches the session between move and duplicate mode
- live `Shift` press/release during a drag enables or clears straight-line axis locking; the first non-zero drag delta while `Shift` is active chooses the locked axis and that same constrained delta is used for both the overlay preview and the final committed move
- live `Ctrl`/`Cmd` press/release during a Comment-node drag expands or shrinks the drag cohort to include nodes fully enclosed by the dragged Comment bounds; partially overlapping nodes are intentionally excluded. The same geometric Comment bounds carry authored connection bends whose positions are inside the Comment, regardless of the wire endpoints, so moving a visual group does not leave its midpoint behind. This is a canvas-model calculation, not a DOM measurement: Comment nodes use their stored height from `data.height`, while normal nodes use the same fixed height estimate used by canvas selection/enclosure math so the result stays deterministic during drag.
- the drag cohort is canonicalized against `nodesById`, so stale selected node ids are filtered out before drop handling
- the hook exposes explicit overlay policy through `draggingNodes` and `draggingConnectionSourceNodeIds` instead of relying on implicit render-side behavior

### Canvas edit history and wire-preview model

Check `isGraphContentReadOnlyState` at the point of writing. A recording
can load after a dialog opens or a Graph Builder draft is prepared.
`useDraggingNode` is the one exception. During playback inspection it updates
node positions directly, leaving wire bends and both history stacks untouched.
Alt-drag cannot duplicate a node. See [Recording playback](studio-server/recording-browser.md)
for tab ownership and the distinction between detached and local recordings.

Library source actions use `domain/nodeLibrary/nodeLibraryOperations.ts` and the
single guarded writer `state/nodeLibrary.ts`; the view owns selection, keyboard
behavior and notification presentation. These operations do not enter graph
command history. Library-dependent history uses the state-independent
`domain/nodeLibrary/nodeLibraryHistory.ts`; `state/nodeLibraryHistory.ts` supplies
the live registry and publishes prepared results. Pure recovery-map helpers live
in `domain/graphEditing/recoverableConnections.ts`, with compatibility re-exports
from their old state module. Edit and Graph Builder preparation types are distinct
from complete history entries, which require library captures. Existing per-owner
multi-graph ordering is preserved instead of sharing a new orchestrator.
Capture only definitions needed by the states an entry can restore, reusing
unchanged captures within merged edits. Deletion remains possible for damaged
nodes; an unsafe restoration reports an error without advancing history.
Restoration retains newer valid definitions and reconciles both restored nodes
and restored wires to existing linked neighbours before publishing state.
Delete captures parked wires for Undo; undoing Add/Paste/Duplicate prunes recovery
entries owned by removed nodes. Both Duplicate commands use the same preflight
on their first application and Redo. Existing damaged selections are compared
by identity and count, so removing a duplicate-ID variant remains a valid repair.
Port inspection treats unresolved library definitions as unknown, preserving
existing wires without restoring unverifiable parked wires. This applies when
editing either endpoint and during library-wide source reconciliation; a known
removed port still retires its wire normally.
History restoration reads the live registry inside its write atom, and related
graphs use the live registry during preparation. It converts Core's typed
`UnknownNodeTypeError` into a controlled library-restoration rejection, leaving
all state untouched and allowing retry after the plugin returns. Other plugin
exceptions retain their original failure semantics.
Whole-graph/related-graph history follows the same rule. Move and width-only
commands need no library capture; resize currently restores whole nodes and does.
Cut requires a successful exact capture, and delayed confirmation must still
match its nodes, owning workspace and clipboard. See the [library save policy](studio-server/development.md#library-history-and-save-integrity).

Standard canvas edits are now expected to be command-backed rather than direct graph mutations.

The current command-backed canvas surface includes:

- add node
- delete node(s)
- move node(s)
- edit node / commit resize
- make connection
- break connection
- rewire connection
- duplicate node / dragged node cohort
- paste nodes

Node copy operations own the bends on their copied connections, regardless of midpoint selection. `nodeActions.ts` translates each copied bend by exactly the node cohort's canvas-coordinate offset and creates an independent point object. Node IDs are remapped through a `Map`, not an object with inherited keys, so imported IDs such as `__proto__` remain ordinary IDs. Paste includes only internal connections (also when pasting into another graph); duplication retains incoming external connections but not outgoing external connections. Paste and Alt-drag select the new nodes and their authored bends together, so the next group move carries both. Copy commands clear stale node hover when changing selection: otherwise an overlapping hovered original can intercept the selected copy's drag handle. Undo restores the previous node/bend selection; Redo reuses the stored geometry and remapped connection identities without applying the offset again. Neither clipboard data nor saved graph data persists midpoint selection.

Canvas auto-layout is no longer a supported user action. The AI graph creator can still arrange generated graph snapshots internally through `useAutoLayoutGraph`, but the canvas no longer exposes a context-menu auto-layout command.

`addNode` also owns editor-side creation behavior in addition to graph mutation: [`packages/app/src/commands/addNodeCommand.ts`](../packages/app/src/commands/addNodeCommand.ts) reads persisted editor preferences from `settingsState` through `resolveEditorPreferences(...)`, applies default node colors when requested, and opens the newly created node in the settings panel when that preference resolves to `true`. Undo clears that editor selection if it is still pointing at the removed node. Default node colors are mapped in [`defaultNodeColors.ts`](../packages/app/src/domain/graphEditing/defaultNodeColors.ts): Graph Input/Output use color 3, Subgraph uses color 2, HTTP Call and LLM Chat use color 6, Text/Prompt/Object use color 4, and Get/Set Global use color 7. This is creation-only styling: saved nodes and project files are never rewritten merely because the palette defaults change.

[`useContextMenuAddNodeConfiguration.ts`](../packages/app/src/hooks/useContextMenuAddNodeConfiguration.ts) builds the **Add node** menu and its search results. The **Code** section contains Code (`codeNew`) and Expression. Filter the final item labels for the case-insensitive marker `(legacy)`, including provider labels such as `Chat (Google, Legacy)`. This also covers plugin and Library entries. Omit empty groups and the retired **Convenience** category. Information panels show only the title and description.

Keep legacy types registered so saved graphs still render, edit and run. To test compatibility, open a graph containing the old node and check its ports or editor directly.

Node resize has a narrower contract than that generic list might imply:

- normal node resize is width-only; height remains body/output-driven rather than user-persisted
- the live drag path updates `visualData.x` and `visualData.width` together so left-edge resizes preserve the right edge
- normal nodes cannot be resized narrower than the width needed for their rendered input/output port labels. [`packages/app/src/utils/nodePortLabelWidth.ts`](../packages/app/src/utils/nodePortLabelWidth.ts) owns the deterministic label-width estimate, including the current UI font scale and uppercase-only port-label letter spacing, [`VisualNode`](../packages/app/src/components/VisualNode.tsx) applies the same minimum as a CSS `min-width` for already-saved narrow nodes in the normal rendering path, and [`NormalVisualNodeContent`](../packages/app/src/components/visualNode/NormalVisualNodeContent.tsx) passes that minimum into the resize math so persisted widths catch up during drag.
- port labels stay inside the normal node shell regardless of connection state; the min-width calculation is therefore allowed to treat the largest visible input label and largest visible output label as the two columns that must fit side by side. Connected-port labels read `--port-connected-label-color` and `--port-connected-label-opacity` so Bright can keep connected labels darker while dark themes retain the existing primary-text treatment. Zoomed-out hover labels keep their older outside-popover positioning so hovering a tiny node does not reflow the canvas.
- normal node headers are full-bleed over the node's 12px card padding through symmetric negative left/right margins in [`packages/app/src/components/nodeStyles.ts`](../packages/app/src/components/nodeStyles.ts). Keep those margins symmetric so the header edge aligns with the body/output shell instead of drifting a pixel inward.
- the conditional input port is rendered in a separate header-level `.node-title-ports.conditional-if-port` layer, but its left edge should still use the same 12px card-padding geometry as the normal `.node-ports` input rail. [`ConditionalIfPort`](../packages/app/src/components/visualNode/ConditionalIfPort.tsx) keeps the synthetic `IF_PORT` circle in the measured port position while rendering a separate lowercase `if` label outside the node, to the left of the port. Mount this helper only for conditional nodes so ordinary nodes do not subscribe to conditional-port canvas state. When the conditional input is connected or targeted by an in-progress wire, the label draws on top of the incoming wire near the port, using the connected-port label color/opacity and background mask without changing its left offset or padding, so the text does not jump when the wire connects. Keep the shared label offset far enough left that the connected-state mask does not cover the port circle. Keep the core `IF_PORT` definition intact so hover/tooling/runtime behavior can still identify the port. Keep that special header-port layer aligned with ordinary input ports rather than tuning it independently.
- the UI settings surface labels the port-label casing preference as `Capitalize node port names`. This is intentionally the inverse of the legacy persisted `preservePortTextCase` key: checked means node ports render uppercase with the uppercase-only letter spacing from `.port-label-uppercase`, unchecked means Rivet preserves the original text case for each port without extra letter spacing. Keep the storage key stable unless a migration is added for existing users.
- when the resized node is part of a multi-selection, [`NodeCanvas`](../packages/app/src/components/NodeCanvas.tsx) snapshots the selected nodes at drag start and applies the same width delta to every selected node that can accept it. Right-edge resize preserves each node's left edge; left-edge resize preserves each node's right edge; nodes that hit their own minimum width shrink less than the source node rather than violating their rendered minimum. Group snapshots compute the same label-based minimum width used by rendered nodes, so offscreen selected nodes are not allowed to persist below their eventual canvas minimum. The reusable resize policy in [`nodeCanvasResizeModel.ts`](../packages/app/src/components/nodeCanvas/nodeCanvasResizeModel.ts) owns selected-group membership, runtime snapshot cloning, change construction with previous nodes for undo, and unchanged-entry filtering; shared resize bounds, command payload shape, and node/list application live in [`nodeResize.ts`](../packages/app/src/utils/nodeResize.ts) so the command and canvas helper depend on the same contract.
- committed resize goes through [`packages/app/src/commands/resizeNodesCommand.ts`](../packages/app/src/commands/resizeNodesCommand.ts), so single-node and selected multi-node edge-resize gestures remain one undoable command without routing through broad node-edit connection reconciliation.
- edge handles live just outside the node border and the port layer sits above them, so connector hit targets keep winning over resize cursors
- node resize handles keep their resize cursor but do not reveal primary-color edge markers on hover; the node card itself is already the visual object being resized, so extra edge lines are intentionally omitted there. Other custom resize affordances such as the node-settings panel edge, resizable code-editor viewport, graph-search panel, left sidebar, and fullscreen output modal still reveal a primary-color edge marker when hovered or actively dragged. Resize cursors are shared through the `--resize-edge-*cursor` CSS tokens and [`packages/app/src/utils/resizeCursors.ts`](../packages/app/src/utils/resizeCursors.ts), and active drags should keep the same cursor through the body-level drag cursor path, not revert once the pointer leaves the narrow handle. The fullscreen output modal positions its side handles against the modal shell, not the viewport or inner body inset, so the highlighted edge aligns with the visible modal side.

Per-graph undo/redo stacks still live in [`packages/app/src/commands/Command.ts`](../packages/app/src/commands/Command.ts).
That history is intentionally scoped to the canvas editing surface. Flows that replace the
current graph's `nodes` or `connections` without going through commands, such as AI graph
rewrites, historical-graph swaps, or prompt-designer graph mutations, should clear the
current graph's history rather than leaving stale commands behind.

Wire dragging now has an important transactional invariant:

- dragging from an already-connected input must not mutate `connectionsState` on drag start
- `draggingWireState` carries `originalConnection` and `rewireSourceInput` metadata for input-origin rewires
- output-port labels are valid primary-button drag activators in addition to the output circles themselves, but the preview wire must still originate from the real output connector because port-position math is keyed to the actual port element. Port mousedown and mouseup handlers must ignore non-primary buttons before entering or finalizing wire/reorder state; right-clicking a connected input port is a context-menu gesture and must not start or finish the connected-input rewire path that can break the original connection.
- output-origin wire gestures enter a sticky connection mode when released on empty canvas instead of canceling. The pending line keeps following the mouse in client space while the user pans or zooms the canvas, so long-distance connections can be made by starting a wire, moving the viewport, and then dropping on a target input. Sticky connection mode exits only when the user connects to an input, right-clicks the canvas, presses `Esc`, or clicks outside the canvas. The `Esc` exit is handled from a capture-phase window listener and consumes the key event so focused panels or other global shortcuts cannot also react to that press. While sticky mode is pending, port `mousedown` handlers must not start a fresh wire or input rewire; the pending output-origin wire remains authoritative until the matching `mouseup` resolves it. Connected-input rewires deliberately keep their older semantics: releasing off-port breaks the original connection instead of entering sticky mode.
- drop resolution flows through [`packages/app/src/domain/graphEditing/wireDragActions.ts`](../packages/app/src/domain/graphEditing/wireDragActions.ts), which resolves a gesture into one semantic action: make connection, rewire connection, break connection, or no-op
- rewiring from an already-connected input has one extra gesture rule: releasing off-port breaks the connection, a zero-movement click on the original connected input also breaks it, and only a real drag that returns to the same endpoint is treated as a no-op
- a completed rewire or disconnect is therefore one undo step

Canvas rendering during a rewire uses preview selectors instead of temporarily mutating the
real graph:

- [`packages/app/src/state/selectors/canvasGraphSelectors.ts`](../packages/app/src/state/selectors/canvasGraphSelectors.ts) exposes `canvasPreviewConnectionsState`
- `canvasPreviewConnectionsState` hides the original wire during an input-origin rewire preview
- the same module exposes `canvasIoDefinitionsForNodeState`, which derives preview-aware port definitions for canvas consumers
- the active rewire source node keeps its real node-local connections for IO derivation so connection-count-driven ports do not collapse under the cursor during preview

When changing canvas behavior, wires, connected-port badges, hover targeting, and port tooltips
should stay on the same preview-aware selector path. Mixing raw `connectionsState` with
preview-aware canvas selectors is a regression risk because dynamic ports can diverge from what
the wire layer is showing.

### Viewport model

Viewport state lives in `canvasPositionState` and uses:

```ts
type CanvasPosition = { x: number; y: number; zoom: number; fromSaved?: boolean };
```

`NodeCanvas` applies the viewport via a CSS transform on `.canvas-contents` and also adjusts the grid background size/position independently.

Important rendering constraint:

- keep the viewport transform 2D; `translateZ(...)` / forced 3D layer promotion on `.canvas-contents` causes visible text/icon anti-aliasing shifts when hovered nodes repaint
- the current viewport path intentionally avoids `translateZ(...)` and `will-change: transform` for that reason

Durable viewport/navigation restore now lives in `projectEditorStateByProjectIdState`, which stores:

- the current `graphNavigationStackState`
- project-scoped `canvasPositionsByGraph`

Important nuance:

- this state is keyed by `project.metadata.id`, not just `graphId`, so different projects that reuse graph IDs do not bleed viewport state into each other
- `useSyncCurrentProjectEditorState` persists from `canvasPositionState` and `graphNavigationStackState` rather than from mouse handlers, so programmatic camera moves such as focus/center operations are also captured
- `useRestorePersistedWorkspace` performs a one-shot boot restore of graph view and viewport without re-running the full project-load path
- `projectEditorHydratedState` gates the active-project sync hook so boot-time defaults do not overwrite persisted editor state before restore runs
- `lastCanvasPositionByGraphState` still exists as a same-session/compatibility cache and migration fallback, but it is no longer the primary reopen source

### Rendering strategy

Key current behaviors:

- nodes outside the visible viewport are skipped via `useVisibleCanvasNodes`
- Comment nodes are a special case in viewport culling because their rendered vertical extent lives in `data.height`; partially visible comments should stay mounted even when their top edge is offscreen
- medium-sized graphs keep offscreen node shells and ports but suspend expensive body/output rendering until the node is near the viewport again or pinned by selection, editing, output expansion, or drag state
- node body height caching is only a pending-render placeholder; it stores only finite positive heights. When a node body resolves to `undefined`, [`useNodeBodyHeight`](../packages/app/src/hooks/useNodeBodyHeight.tsx) must clear the cached height and the empty `.node-body` wrapper must collapse its margin so settings-driven body removal does not leave stale vertical space. [`NodeBody`](../packages/app/src/components/NodeBody.tsx) also caches known-empty body results and must not render an empty pending placeholder during drag/remount, because even a zero-height child makes `.node-body` non-empty and reintroduces the margin that shifts ports.
- wires are only rendered above a zoom threshold
- static wire rendering is narrowed to candidate connections near the viewport or otherwise highlighted/running, then clipped against the current viewport on every live pan/zoom update
- viewport bounds and wire clipping are based on the actual `.node-canvas` layout client size through [`packages/app/src/hooks/useViewportBounds.ts`](../packages/app/src/hooks/useViewportBounds.ts), not only `window.innerWidth`/`innerHeight`; hosted iframe wrappers and modal overlays can change the embedded canvas size without a reliable child-window resize event, so canvas-bound `ResizeObserver` updates and explicit clip-rect plumbing into wire rendering must stay in this path
- port-position measurement stays decoupled from viewport pan/zoom, but active node drags and wire drags intentionally remeasure ports every animation frame so wires keep following overlay-transformed dragged nodes and newly revealed auto-scroll targets before drop
- viewport visibility must not freeze during passive canvas motion; panning, zooming, interactive node drags, and wire drags all need newly revealed nodes and ports mounted immediately so live connection previews stay visually correct
- connector-layout invalidation now belongs in [`packages/app/src/hooks/useNodePortPositions.ts`](../packages/app/src/hooks/useNodePortPositions.ts): it watches rendered node/port layout churn with `MutationObserver` and `ResizeObserver` and coalesces remeasurement through `requestAnimationFrame`, so moved connectors redraw their wires as soon as the DOM layout settles instead of waiting for unrelated viewport motion
- nodes use a distinct zoomed-out content renderer below zoom thresholds
- move drags remove source nodes from the main render pass and show them via `DragOverlay`
- duplicate drags keep the source nodes visible in place and show duplicate preview nodes in `DragOverlay`
- drag-overlay wires only follow move drags; duplicate preview is intentionally node-only today
- drag overlays inherit execution/error styling and expanded-output state from the source nodes; duplicate preview ids are only render ids and must not be treated as execution-history ids
- drag overlays that preserve hover controls must also render node outputs with the same hover preview contract as ordinary hovered nodes: [`VisualNode`](../packages/app/src/components/VisualNode.tsx) passes that state into [`NodeOutput`](../packages/app/src/components/NodeOutput.tsx), and [`nodeStyles`](../packages/app/src/components/nodeStyles.ts) applies the hover output max-height to `:hover`, `.hovered`, and `.showHoverControls`. Otherwise the output panel can shrink during a drag even though it was expanded by hover just before the drag started. [`NodeCanvas`](../packages/app/src/components/NodeCanvas.tsx) must clear `hoveringNodeState` on drag start because the source node can unmount during drag and miss its normal `mouseleave`; on move-drag end it seeds hover with the active node before committing the drop, then resyncs hover from the element under the pointer after the drop render instead of forcing an immediate unhover/rehover flash. Node-output fade-in is keyed by resolved output content in [`NodeOutputContentState`](../packages/app/src/components/nodeOutput/NodeOutputContentState.tsx), so mounting the same output in the drag overlay or back in the normal node after drop must not replay the fade and visually blink.
- the floating `Shift` selection-box mouse indicator should stay suppressed during active node drags so it does not conflict with the straight-line drag affordance
- hover styling is a distinct render path from true selection; hovered nodes get lightweight visual treatment without reusing the stronger selected-node styling
- Comment nodes still behave like background elements when selected: they show the primary selection border, but should not be promoted above normal nodes in the stacking order. Newly created Comment nodes default their body background to 50% gray with the existing low alpha (`rgba(128,128,128,0.05)`), so the gray level changes without making comments more opaque.
- Canvas layers are pointer-transparent, and rendered `.node` elements explicitly opt back into pointer events. Comment node bodies are special artboard-pan targets so large background comments do not block panning. Canvas pan start accepts the root `.node-canvas` plus the transparent `.canvas-contents`/`.nodes` layers and `.node.isComment .node-body`, but rejects all other `.node` descendants before starting an artboard drag. Node title handles mark a primary-button node-drag gesture on pointer/mouse down before dnd-kit formally starts the drag; canvas pan start, move, and mouse-up handling all refuse to pan while that gesture is active. Node drag start still cancels any active canvas drag as a guard against mixed drag sessions. Keep the comment title and resize handles pointer-enabled; body markdown links and text are presentation-only on the canvas, and editing should go through the title/gear affordance or settings panel. The comment title uses the solid header color, while the comment body owns the remaining height, clips to the node's bottom radius, and avoids shared node-body spacing so it does not leave a transparent footer strip. Comment Markdown headings use an explicit line-height in [`CommentNode.tsx`](../packages/app/src/components/nodes/CommentNode.tsx) because their intentionally large H1-H6 sizes can wrap inside narrow comments. Comment drag previews are rendered back into the canvas node layer instead of the foreground `DragOverlay`, so comments stay above the artboard but below connections while they are being moved.
- the multi-node alignment toolbar should only appear for editable multi-selection sessions; it stays hidden for single-node selection, read-only graphs, and active node drags

### Contexts instead of prop drilling

`NodeCanvas` provides two React contexts via [`CanvasContext.tsx`](../packages/app/src/components/CanvasContext.tsx):

- `CanvasViewContext`
- `CanvasHandlersContext`

These carry view-state and interaction callbacks down into `VisualNode`, `NormalVisualNodeContent`, `ZoomedOutVisualNodeContent`, and ports.

This is a major structural point: event handlers are no longer passed as a large prop bag through multiple levels.

### `VisualNode`

`VisualNode` is the boundary between canvas-level behavior and per-node UI rendering.

Current responsibilities:

- derive CSS variables from node colors; [`nodeColor.ts`](../packages/app/src/utils/nodeColor.ts) is the shared app-side contract for translating saved `{ bg, border }` visual data into header fill, frame behavior, and header foreground contrast. Literal node palette colors and literal saved colors use [`colorContrast.ts`](../packages/app/src/utils/colorContrast.ts) for the base black/white contrast math, but node headers apply a small readability layer for saturated mid-dark colors so purple/red headers use white text/icons when white remains readable instead of following strict contrast-ratio preference for black. Generic primary-filled controls should keep using the plain contrast helper so theme accent foregrounds do not inherit node-header-only visual rules. The uncolored/default node skin renders through the dedicated `--node-color-0` / `--node-color-0-foreground` tokens rather than the generic `--grey-darkish` surface token, so light themes can tune neutral node contrast without changing menu, panel, or modal surfaces. Canvas node bodies use the separate `--node-body-bg` token, and graph-search mini-node content plus the node-color picker preview swatch use that same token so Bright can darken node bodies without also darkening generic forms, modals, or settings panels. Resting node cards use `--node-resting-shadow` instead of a hard-coded shadow so Bright can keep a stronger light-theme resting shadow without changing drag overlays, glow states, or menu/action shadows. Saved legacy `var(--grey-darkish)` default node colors are normalized to `--node-color-0` at render time, while the color picker still writes the project-compatible `var(--grey-darkish)` value for the explicit default border+header option.
- keep the node frame overlay passive for unselected/unhovered nodes unless the node has an explicit visible border color; header-only node colors paint the header but leave the resting card frame transparent, legacy border-only values are normalized to header-only at render time, and selection, hover, search-match, graph-diff, and explicit border+header colors are the paths that should paint the card frame
- render node-color picker swatches with the same semantics they apply: the first swatch for each color is header-only and has no visible border in the palette/trigger, while the second swatch is border+header and shows the visible frame. The large node-settings picker trigger uses `--node-color-picker-trigger-border` and `--node-color-picker-trigger-icon` instead of hard-coded white so Bright can render the button outline and palette badge as translucent dark chrome with the same subtle opacity levels dark themes use for their white chrome. The swatch body uses `--node-color-picker-swatch-body-bg`, not the live canvas `--node-body-bg`, so Bright can show clean white mini-node bodies in the picker while actual canvas nodes keep their slightly darker body surface.
- choose between normal and zoomed-out rendering
- reflect execution state classes (`success`, `error`, `running`, `not-ran`)
- reflect graph/history state (`selected`, changed, output-expanded, disabled, conditional, split)
- reflect hover state separately from selection state
- start node editing on double-click for known node types; the node root is blurred before opening settings so focus-only header affordances such as the gear icon do not stay visible after the pointer leaves

Canvas body previews also need to stay aggressively bounded. Text-like node previews should not
rely on line-count truncation alone, because very large single-line payloads such as pasted base64
blobs can still freeze drag and render paths if the full line is rendered into the node body.
`TextNode` now trims preview lines to a fixed width and keeps a hard total preview character cap
as a backstop. Its `prompt-interpolation-markdown` colorized canvas body preview uses normal
word-boundary wrapping inside the node card instead of breaking words character-by-character. The
app normalizes Monaco-generated non-breaking spaces back to regular spaces for this wrapped preview
path so highlighted Text node content still has natural word break points.
Object node source previews are different on purpose: JSON-like source remains preformatted and
horizontally clipped with `overflow: hidden` rather than CSS ellipsis, so narrowed Object nodes do
not show a misleading `...` at the right edge of the body.
Markdown body previews should avoid formatting-only blank lines. The app overrides `PromptNode`
with [`packages/app/src/components/nodes/PromptNode.tsx`](../packages/app/src/components/nodes/PromptNode.tsx)
so its role label and prompt preview live in one compact DOM block with no spacer line while
preserving internal blank prompt lines. The prompt preview now uses the same
`ColorizedNodeBody` and `prompt-interpolation-markdown` Monaco theme as Text, so Markdown syntax
and interpolation tokens receive matching colors. The shared colorized renderer normalizes Monaco's
non-breaking spaces for normal word wrapping, and Prompt uses the same bounded text preview helper
as Text. Keep the role and colorized preview in one block without a Markdown-renderer spacer.
`ToolNode` renders a `Name:` field with a muted label, then a separator and a
description using the same clipped, colorized prompt preview as Text nodes.
Its render tests exercise the actual component markup, escaping, and clipping;
only the browser-only Monaco import is stubbed for the static renderer. The app-side
[`NodeBody`](../packages/app/src/components/NodeBody.tsx) markdown renderer trims first/last child
margins and resets body-local `pre` margins for node bodies so Markdown paragraph defaults and
colorized preview defaults do not reintroduce visual spacer lines. Generic node body previews
default to the shared monospace UI font so plain, markdown, and prompt-like bodies use the same
node-card typography unless a body spec explicitly opts into sans-serif text; the shared
[`nodeStyles`](../packages/app/src/components/nodeStyles.ts) also forces body-local `<pre>`
elements to inherit that font so custom body renderers do not fall back to browser-default monospace.

It also depends on both:

- `useCanvasViewContext`
- `useCanvasHandlersContext`

That makes it a key seam when changing how interaction is propagated through the node tree.

Hover targeting is intentionally driven by `mouseenter` / `mouseleave` semantics at the node boundary rather than bubbling `mouseover` / `mouseout`. Regressing that distinction makes hover state flap while moving across child content inside the same node.

Project compare canvas rendering is a presentation layer only. [`NodeCanvas`](../packages/app/src/components/NodeCanvas.tsx) reads `selectedGraphProjectComparisonState`, asks [`projectComparisonCanvas.ts`](../packages/app/src/components/nodeCanvas/projectComparisonCanvas.ts) for the complete canvas render state, passes `compareChangeKind` through [`NodeCanvasViewport`](../packages/app/src/components/nodeCanvas/NodeCanvasViewport.tsx) to current `VisualNode` instances, and renders removed nodes from the comparison's `before` graph as non-interactive ghost nodes. That helper owns node frame status, removed-node lookup, changed/added connection status, and removed/rewired connection lists so the canvas shell does not reinterpret comparison records inline. Node frame status must come only from node comparisons: actual added current non-comment nodes receive a green inner-plus-offset frame, changed current non-comment nodes receive a bright-warning inner-plus-offset frame, and unchanged nodes that are only endpoints of added/changed connections receive no node frame. Comment nodes are annotation/background elements and are filtered out by core's node/connection comparison helpers, including connections attached to comments. Current changed nodes also get a compare-details header button that opens [`ProjectComparisonNodeChangesModal`](../packages/app/src/components/ProjectComparisonNodeChangesModal.tsx) with `Previous`/`Current` values only for changed node attributes, including nested `data` paths, making title renames and node-specific setting changes inspectable without changing the node editor itself. The modal renders those values as a side-by-side diff with red previous hunks, green current hunks, and scrollbar-adjacent markers for long values, while the comparison helper still owns the actual changed-path detection. [`WireLayer`](../packages/app/src/components/WireLayer.tsx) uses `getProjectConnectionComparisonKey(...)` from core to highlight added/changed current wires and draw removed/rewired previous wires as dashed ghosts. Core project comparison intentionally ignores `visualData.x`, `visualData.y`, and `visualData.zIndex` so dragging nodes or changing z-order does not create changed-node diagnostics; visual size/color still count as node appearance changes. Subgraph `data.inputPortOrder` and `data.outputPortOrder` are also ignored because they only rearrange existing visible ports for that one node instance. This must not mutate graph state, connection ids, execution data, selection state, or YAML serialization.

## Graph List and Sidebar Graph Management

The sidebar graph tree is no longer just a flat list of graphs.

The app now also has a small internal graph-editing domain layer under:

- [`packages/app/src/domain/graphEditing/nodeActions.ts`](../packages/app/src/domain/graphEditing/nodeActions.ts)
- [`packages/app/src/domain/graphEditing/connectionActions.ts`](../packages/app/src/domain/graphEditing/connectionActions.ts)
- [`packages/app/src/domain/graphEditing/navigationActions.ts`](../packages/app/src/domain/graphEditing/navigationActions.ts)
- [`packages/app/src/domain/graphEditing/graphListActions.ts`](../packages/app/src/domain/graphEditing/graphListActions.ts)

Those modules hold plain graph-editing sequences and state-transition helpers that are reused by commands and hooks.
They also now encode a couple of important behavior invariants that callers rely on:

- node duplication helpers must return structurally independent node data so editing a duplicate does not mutate the original node through shared nested references
- single-node duplication places the copy below and slightly to the right of the source node through the shared duplicate offset in [`nodeActions.ts`](../packages/app/src/domain/graphEditing/nodeActions.ts), so context-menu and hotkey duplicates do not stack directly under the original
- multi-node duplication helpers must preserve the duplicated cohort's internal connections and duplicated incoming connections from external source nodes
- graph-list folder creation helpers must return unique folder paths within the target parent so repeated "new folder" actions do not collide with existing graph or folder names
- folder rename/delete helpers should only rewrite or clear the active graph when the active graph is actually inside the affected folder subtree

### `GraphList`

Responsibilities:

- graph-name filter input
- context menu UI for graphs/folders/list root, using pure menu builders from [`graphListContextMenu.ts`](../packages/app/src/components/graphList/graphListContextMenu.ts)
- DnD container for graph/folder moves
- rendering `FolderItem` recursively
- owning context-menu command dispatch and modal state for graph delete confirmation, graph info, and project settings

Graph-tree presentation derivation that is not actual row rendering belongs in [`useGraphListPresentation.ts`](../packages/app/src/components/graphList/useGraphListPresentation.ts). That helper owns the visible folder tree including comparison-removed ghost graphs, visible folder paths for bulk expand/collapse, safe context-menu presentation flags, graph comparison badge kinds, reachability buckets/notices, reverse-reference dots for graphs and web apps, collapsed-folder active/reference markers, running/main-graph flags, folder counts, and unreachable-indicator visibility. Folder tree construction and comparison ghost insertion share the path-walking helpers in [`graphFolders.ts`](../packages/app/src/components/graphList/graphFolders.ts) so normal graphs, empty folders, and removed comparison graphs cannot drift. `GraphList` should consume that presentation model and stay focused on rendering rows, dispatching commands, and owning modals.

The reachability analysis requires a valid configured Main Graph. When present, valid same-project target IDs stored by web-app Button or Chat actions are additional definite entry points and their ordinary supported graph dependencies are followed. A web app remains a project resource rather than a graph: it cannot be the Main Graph or appear in the execution schedule. When a graph is open, the graph-reference setting also adds the standard active-color reference dot to each web app with a direct Button or Chat action targeting that graph.

The shared graph-reference dot stays inside the selectable row's left padding. The graph list clips only horizontal overflow after labels have wrapped, so positioning that dot outside the row would cut it off.

Tree guide lines are visual-only: expanded non-empty folders draw a subtle vertical line below the open-folder icon from CSS, using the same `--graph-item-indent` custom property that drives row indentation. The guide line paints above hover/selection row backgrounds so the nesting rail stays visible, while active drag z-index still wins for the dragged row. Do not move that visual state into the graph/folder data model.

When a sidebar label wraps, item-attached state marks stay with its first line: the Main Graph star and folder count use first-line baseline alignment, while the reference dot uses that first line's vertical center. They must not be vertically centered within the whole multi-line row.

The Main Graph star path sits high within its SVG viewBox, so its baseline-aligned element needs a small downward visual compensation. This supersedes older references to an upward adjustment; do not restore that shift.

Folder rows are visually distinct from graph rows: folder names are bold, use closed/open folder icons before the name, and show a filled pill with the recursive graph count after the name. Graph and folder names use the compact UI font-size token so they stay tied to the user's base font-size setting while reading larger than secondary graph-list chrome. Project, graph, folder, and web-app names wrap inside their available sidebar width, including long unbroken names; they must never be ellipsized or clipped merely because they need additional lines. The graph-count pill background follows the folder label color so the count reads as part of the folder label instead of as a separate grey status chip. Graph rows keep normal-weight text plus their reachability/reference indicators, and the configured Main Graph gets a star icon after the name sized from the graph-name font with a tiny upward optical adjustment so the marker reads like part of the label. Newly created standalone graphs use the default name `Untitled graph`, with numeric suffixes generated by `buildUntitledGraph(...)` in the current folder when needed; keep that casing distinct from the configured `Main Graph` label. Running graphs show the shared [`NodeRunningIndicator`](../packages/app/src/components/visualNode/NodeRunningIndicator.tsx) ring with no delay so the graph tree matches node/header loading states instead of using a separate legacy spinner; `GraphList` scopes that ring to the graph-name font-size so the preloader reads like part of the row label rather than a full node-header status icon. Graph row hover and selection surfaces live on the inset clickable graph-name block, not the full rail-width row; keep the rounded block aligned to the same side margin as the graph-name filter edit so the graph list reads like a set of compact navigable items rather than full-width bars. Graph and folder names are passive labels and intentionally have no hover tooltip. Graph and folder rows are draggable directly from that rounded block without a separate drag icon; `GraphList` gives the pointer sensor a small movement threshold so ordinary clicks still select graphs or expand folders. While dragging, the transformed `FolderItem` must establish a positioned z-index stacking context so the dragged row paints above sibling graph names whether the user drags upward or downward. The folder icon, uniform-stroke single broken-thread unreachable icon, and graph-name text all sit inside that rounded block so hover/selection reads as one item; keep the unreachable icon close to the right edge of the row instead of spacing it like a text badge, and keep its tooltip scoped to the icon so graph names remain passive labels. Nested children are indented so their text begins under the parent folder label, excluding the folder icon. The graph tree sorts folders before graph rows and compares names case-insensitively at every level, so uppercase graph or folder names do not jump ahead of lowercase names. The graph panel starts with neutral `Search`, `Project settings`, and `Node library` buttons, then the graph-name filter edit with placeholder copy that says it filters graph names, not a general project search. Those project-panel controls use the same rounded grey hover surface as ordinary graph rows through non-layout pseudo-elements, so hover polish does not change their established row padding/min-height; the toolbar keeps a slightly larger vertical gap so those hover surfaces have breathing room, and the filter row applies the same surface on hover and focus-within so pointer and keyboard affordances stay aligned. The `Graphs` settings page can hide unreachable graph indicators and can hide reverse reference dots independently; when unreachable indicators are hidden, `useGraphListPresentation(...)` skips reachability analysis and its notices. Reachability counts an enabled, connected `Delegate Tool Call` as a static edge only when it can actually dispatch: manual mode uses its configured handler/fallback graph IDs, while Auto Delegate uses only static names from connected `Tool` nodes and marks the exact-name graph when present, otherwise the first graph whose name contains the tool name, matching runtime selection. Dynamic Tool-name inputs do not prove a target. The graph-reference dot is reverse dependency visibility for the currently open graph, but it intentionally excludes `Delegate Tool Call` nodes entirely because auto-delegate can theoretically route to any named graph and would otherwise make one delegate node mark nearly every graph as referenced. `ProjectInfoModal` uses the same star next to the Main Graph field label so the marker has an obvious legend where the setting is configured. Graph-list context menus render flat rows through `PopupMenuItem` and the global popup-menu styling from `PopupMenu.tsx`, including icons, separators, and danger coloring; they should not use the canvas `ContextMenuItem` because graph-list menus have no submenus or info boxes. Bulk `Collapse all folders` and `Expand all folders` commands live in the root-list and folder context menus rather than permanent toolbar rows, and write the same project-scoped `expandedFoldersState` keys as individual folder clicks. Graph row and folder menus should render only when the captured right-click target still resolves to an existing graph or folder path, because `LeftSidebar` is outside the graph-builder error boundary and right-click state must not let malformed or stale graph metadata throw during render. Graph row menus are ordered as `Rename`, `Duplicate`, `Copy graph`, `Graph info`, `Make main graph` when available, and danger-toned `Delete`; the currently configured Main Graph omits `Make main graph`. Graph-list menus are editing/navigation menus only; graph execution stays in the canvas action bar. Deleting a graph from the graph-list context menu opens a confirmation modal before calling the shared graph deletion hook.

Ctrl-clicking a folder on Windows/Linux or Cmd-clicking one on macOS applies that folder's next expanded state to every visible project folder. A plain folder click still changes only that folder. The modifier gesture reuses the project-scoped expansion state and visible-folder set that the graph-tree context menu uses for `Collapse all folders` and `Expand all folders`.

`Copy graph` and `Copy folder` put a deep snapshot of the selected graph(s) in the editor's session-only graph clipboard; an active graph contributes its unsaved canvas state. Empty folders do not offer Copy. Folder and root menus offer `Paste graphs` only for graph clipboard contents, while canvas node-paste commands accept only node clipboard contents. [`graphClipboardActions.ts`](../packages/app/src/domain/graphEditing/graphClipboardActions.ts) builds a complete batch before one `savedGraphsState` update: pasted graph and node IDs are fresh, connections follow the new node IDs, references between copied graphs follow the new graph IDs, and external graph references stay as authored. A single graph keeps its leaf name; a folder keeps its hierarchy beneath the chosen destination and resolves root name collisions with ` (Copy)` suffixes. The destination project is persisted only by its ordinary Save flow. This clipboard does not copy project-level resources, the source project's Main Graph designation, or uncopied dependencies.

Graph clipboard items distinguish a single graph from a folder snapshot; the folder variant requires its source folder path to preserve relative hierarchy. Graph IDs are opaque when rewriting references. The shared template/clipboard remapper must use only explicitly present old-to-new mappings; inherited object properties such as `toString` are not graph mappings. Incomplete legacy variant data and handler entries are left untouched rather than crashing Paste; valid graph-reference fields in neighboring entries still remap. The hosted acceptance fixture closes the destination tab and opens it again from the workflow tree after Save so it verifies API-backed persistence rather than merely an in-memory tab snapshot.

Project compare graph badges are read-only diagnostics layered onto this tree. Existing graphs marked `added` or `changed` by `activeProjectComparisonState` get a small badge on their graph row, removed graphs are injected into the visible tree as non-interactive ghost rows from the reference project's folder path, and collapsed folders summarize descendant added/changed/removed badges so hidden nested graph differences remain visible without duplicating child badges while a folder is expanded. Removed graph rows must never be draggable, selectable, or context-menu graph targets because they are not part of the current project.

Graph-tree keyboard focus is intentional: `GraphList` focuses its container on non-interactive primary-button panel clicks and handles plain `F2` there to start renaming the currently open graph while keyboard focus is still in the graph tree. A hosted wrapper must not capture or relay that iframe F2 to a parent project tree: F2 belongs to the focused panel, so only a Server-tree focus can begin a Server project rename. `GraphList` must not focus its container from right-clicks because context-menu opening should not route through editor/host focus bridge code while a popup is being opened. This shortcut must ignore interactive targets such as the graph filter input and clears the graph-name filter before renaming so the current graph row is visible. `useGraphOperations.startRename(...)` expands ancestor folders before rendering the rename field so a nested selected graph can be renamed even if its folder was collapsed. Inline graph/folder rename commits only on `Enter`; `Escape`, blur, and capture-phase pointerdown outside the rename field cancel the rename so canvas clicks and other accidental focus changes do not save partial names.

Collapsed reference visibility follows the same graph-tree presentation layer:
when graph reference indicators are enabled and a referencing graph is hidden
inside a collapsed folder, that folder row shows a paler reference dot using the
same dim active color as the collapsed-folder highlight for the currently open
graph. Expanded folders rely on their visible child graph row dots instead of
duplicating the indicator on the folder row.

### `useGraphOperations`

Owns graph/folder operations previously bundled into the component:

- search text
- filtered/folderized graph set
- rename in-progress state
- transient folder-name preservation
- new graph creation
- new folder creation
- delete graph
- delete folder
- duplicate graph
- import graph
- rename graph/folder path updates
- graph selection and optional run action

Current boundary:

- `useGraphOperations` is now mostly a UI adapter over `graphListActions.ts`
- graph/folder naming, deletion, and path-rename sequencing are kept out of the React hook body
- graph moves preserve the source parent folder as an explicit transient folder name when the moved graph was the last item that made that folder visible, so drag/drop does not make an emptied folder disappear while the project is open
- command-oriented graph editing behavior can now reuse the same domain helpers instead of rebuilding folder/path logic inline

### `useGraphListDragDrop`

Owns graph/folder drag state:

- active dragged item path
- hovered folder path
- drag start/end/over handlers

This split is a current architectural fact and should be preserved or expanded rather than collapsed during refactors.

## Prompt Designer

The prompt-designer area is still feature-rich, but it has also already been partially decomposed.

### `PromptDesigner`

Current responsibilities:

- overlay lifecycle
- attach to an inline LLM Chat node selected in prompt-designer state
- hydrate prompt-designer config from the attached node
- hydrate initial message list from prior node execution input data
- run ad-hoc chat requests
- show the current response
- hand repeated cases, assertions, evaluator graphs, baselines, and retained runs to Evaluations

### Extracted pieces

- `usePromptDesignerMessages`
- `usePromptDesignerAttachedNode`
- `usePromptDesignerRunActions`
- `PromptDesignerConfigPanel`
  reuses the shared numeric editor for Temperature and output-token drafts.
  Blank Temperature means provider default, including the preview request; zero
  and decimals are preserved. Invalid numeric drafts never enter configuration.
  Blur reconciles the displayed draft with the stored value, even if a parent's
  clamp rejected an edit without changing that value; it never adds another edit.
  Text events capture their values before scheduling functional state updates.
- `PromptDesignerMessageList`
- `PromptDesignerResponsePane`
- `PromptDesignerComponents`

Current architectural detail:

- [`packages/app/src/components/PromptDesigner.tsx`](../packages/app/src/components/PromptDesigner.tsx) now acts as the overlay shell and high-level coordinator
- attached-node syncing and config hydration live in [`packages/app/src/components/promptDesigner/usePromptDesignerAttachedNode.ts`](../packages/app/src/components/promptDesigner/usePromptDesignerAttachedNode.ts)
  and use project/graph/node/run identity, not node ID alone. Changing attachment
  resets numeric drafts and messages; missing historical inputs do not retain
  another attachment's prompts. Reopening the same attachment preserves its
  ephemeral preview configuration.
- ad-hoc run orchestration and abort handling live in [`packages/app/src/components/promptDesigner/usePromptDesignerRunActions.ts`](../packages/app/src/components/promptDesigner/usePromptDesignerRunActions.ts)
  and are fenced by the current request and attachment lifetime. Closing,
  switching attachment or starting a newer preview retires the old request;
  late results cannot change the response or clear the newer run's progress.
  The preview action stays available as **Restart preview** while running, with
  inline progress feedback rather than cancellation-error notifications.
- the left and center panes are rendered through [`packages/app/src/components/promptDesigner/PromptDesignerMessageList.tsx`](../packages/app/src/components/promptDesigner/PromptDesignerMessageList.tsx) and [`packages/app/src/components/promptDesigner/PromptDesignerResponsePane.tsx`](../packages/app/src/components/promptDesigner/PromptDesignerResponsePane.tsx)
- **Open in Evaluations** is the only repeated-testing surface. It keeps prompt tuning from owning a second suite, sampling, evaluator, and reporting implementation. Evaluation suites target complete graphs, bind named dataset inputs, and use the current graph snapshot when they run.

This keeps prompt-designer overlay composition separate from chat-node syncing and one-off request execution, while Evaluations owns durable quality measurement.

## State Model

The app uses Jotai heavily. State is spread across domain files rather than a single store.

### Graph state

Primary graph state is re-exported through [`packages/app/src/state/graph.ts`](../packages/app/src/state/graph.ts).

Important pieces:

- `graphState`
- `nodesState`
- `connectionsState`
- `graphMetadataState`
- `historicalGraphState`
- `historicalChangedNodesState`
- `isReadOnlyGraphState` locks historical views, including movement
- `isGraphContentReadOnlyState` combines that lock with the active tab’s `isRecordingProjectState`
- lookup/selectors such as `nodesByIdState`, `nodeByIdState`, `nodeInstanceByIdState`, and IO-definition selectors

Important nuance:

- `graphState` lives in the grouped `graph` hybrid-storage namespace and represents the active editable graph, not an always-live mirror of `projectState.graphs`
- save, graph-switch, and local-execution paths explicitly merge the latest `graphState` back into the project when they need an authoritative project payload

Maintenance-critical detail:

- `cleanupNodeAtomFamilies(nodeIds)` clears node-keyed atom families in graph state, execution state, and graph-builder state.

That cleanup runs during graph/project switching and is explicitly there to prevent leaked/stale atom-family state.

### Graph-builder state

[`packages/app/src/state/graphBuilder.ts`](../packages/app/src/state/graphBuilder.ts) owns canvas/editor interaction state:

- selected nodes
- editing node
- canvas position
- remembered canvas positions per graph
- dragging nodes
- dragging wire, including transactional rewire metadata
- closest valid port during wire drag
- graph navigation stack
- nodes with expanded inline output
- current-graph search state and project-wide go-to UI state
- hovered node
- sidebar visibility
- viewing node changes

### Saved-project state

[`packages/app/src/state/savedGraphs.ts`](../packages/app/src/state/savedGraphs.ts) is broader than the filename suggests.

It owns:

- `projectState`
- referenced projects
- project static data
- loaded project path state
- graph list derived from the project
- project plugin specs, derived from plugin nodes rather than manually installed
- open-project workspace state
- per-project context values

Important nuance:

- `projectState` is stored as `Omit<Project, 'data'>`
- `savedGraphsState` is a project-backed view over `projectState.graphs`
- active graph edits can exist in `graphState` before they are merged back into `projectState.graphs`; that sync boundary is owned by `useSaveCurrentGraph` and the workspace transition layer
- large attached static data is held separately in `projectDataState`
- per-project context values are persisted separately via `projectContextState(projectId)`, keyed by `project.metadata.id`; closing or replacing a project may release the cached atom with `releaseProjectContextState(projectId)`, but must not delete the persisted `projectContext__"<projectId>"` entry because these app-local values are expected to survive project close/reopen and app restart
- app-side execution paths must convert `projectContextState` through [`getProjectContextValues`](../packages/app/src/utils/projectContextValues.ts) before starting a graph; it unwraps and clones the stored values so local browser-mode node code cannot mutate persisted UI state by reference. Normal browser runs, Node/remote runs, Evaluations test runs, and Gentrace test runs should all receive the same `Record<string, DataValue>` payload for `Context` nodes and `@context.*` interpolation
- `projectsState` stores lightweight tab metadata separately from content in memory; tabs, content snapshots and baselines are persisted together in the coherent recovery envelope, not independently acknowledged records
- full restoration payloads for inactive tabs live in `openedProjectSnapshotsState` and are treated as explicit restoration artifacts instead of the canonical tab model
- switching away from an already-open project must refresh that restoration payload even when the project currently has zero graphs. Deleting the last graph from an unsaved tab is still meaningful editor state, so the workspace transition layer keys snapshot eligibility off the open-project tab store as well as loaded-project, graph, and navigation state. When assembling that snapshot, detached `emptyNodeGraph()` placeholders are skipped unless they already belong to `projectState.graphs`, which prevents an all-graphs-deleted project from resurrecting a temporary blank graph on the next tab switch.
- Library nodes live in `projectState.nodePrefabs`, not in `graphState`. The selected Node library resource and its canvas position are transient, project-keyed state owned by [`state/workspaceTarget.ts`](../packages/app/src/state/workspaceTarget.ts). Closing a project clears that project's resource state, while tab restoration may return to the same project's last resource without leaking Node library selection into another project. Library nodes are serialized with the project through core `Project.nodePrefabs`, while the Node library editor itself is not a graph and should not be added to graph lists, reachability, main-graph selection, execution, or graph-history restoration.
- when replacing the current project, `projectDataState` is replaced for the new project and the active static-data store is cleared before loading the new project's data

### App-owned local databases

Desktop and standalone browser installations use the app-local `idb` dependency
for IndexedDB. Each profile owns its data. Keep these database and store names
stable across upgrades.

- [`state/storage/indexedDB.ts`](../packages/app/src/state/storage/indexedDB.ts)
  owns `jotai-store` version 1 and its `state` object store. Missing values
  remain `null`. Only an absent IndexedDB API selects memory storage. A blocked
  getter can throw before React mounts, so access it on the first recoverable
  read and let **Retry loading** reopen the same store. Each backend caches
  one recoverable connection and waits for writes to commit.
  [`workspaceRecovery.ts`](../packages/app/src/state/storage/workspaceRecovery.ts)
  wraps workspace groups in one versioned, read-back-verified, document-local
  checkpoint; selected missing/corrupt authorities are errors, not empty defaults.
- [`providers/StaticDataStore.ts`](../packages/app/src/providers/StaticDataStore.ts)
  provides the derived document-local memory cache. Duplicate inserts still
  fail instead of overwriting. The default `BrowserStaticDataStore` only reads
  legacy `rivet_static_data` version 2 / `data` during compatibility bootstrap;
  it never writes or clears that shared database. Payload authority is the
  workspace checkpoint and project file. [`useStaticDataDatabase.ts`](../packages/app/src/hooks/useStaticDataDatabase.ts)
  resolves the provider rather than opening connections itself; embedded hosts
  can still inject a `StaticDataStore`.
- [`io/BrowserDatasetProvider.ts`](../packages/app/src/io/BrowserDatasetProvider.ts)
  owns `datasets` version 4 and its `datasets` and `data` object stores. Both use
  `[projectId, datasetId]` keys; runtime dataset IDs remain unchanged. The
  `by-project` metadata index bounds tab reads and replacement to their owner.
  The upgrade atomically rekeys v2/v3 records one dataset at a time, preserving
  missing-data fallback and rolling back on failure. Imports bind metadata to
  the receiving project, so copies and detached previews cannot overwrite an
  unrelated owner's cache. Project cleanup shares the import transaction without
  activating its target or superseding a newer selection. The
  provider caches one internal connection, resets it after blocking or
  termination, and continues returning a fresh native `IDBDatabase` from the
  public `getDatasetDatabase()` compatibility method.
- [EvaluationRunStore.ts](../packages/app/src/providers/EvaluationRunStore.ts)
  implements the complete local `EvaluationStore`. Desktop requires IndexedDB.
  The local library loads independently of workspace recovery. The editor can
  open even when a [desktop import](EVALUATIONS.md#desktop-upgrades) stalls or fails.
  The standalone browser can fall back to local storage only before its first
  successful IndexedDB access.
- [EvaluationDatabase.ts](../packages/app/src/providers/EvaluationDatabase.ts)
  owns `rivet_evaluation_history` version 1 and its `values` store. Keep a
  connection and its key prefix together. The shared write helper explicitly
  aborts on exceptions, including synchronous errors after earlier requests
  succeeded. Await the transaction commit before reporting success.
  Desktop selects the source on first access, including calls before workspace
  initialization. The `desktop-evaluation-source:v1` marker lives in `values`.
  With no previous desktop file or an empty, unfinished browser import,
  `webview` retains the existing keys and legacy Jotai/local-storage migration.
  For a completed native store, `imported` selects the `desktop-v1:` key prefix
  even when the snapshot is empty. The previous WebView copy may contain
  deleted runs or obsolete definitions. Preserve it and never fall through to
  its keys when an imported value is absent.
- [evaluation_import.rs](../packages/app/src-tauri/src/evaluation_import.rs)
  provides the single upgrade command `read_legacy_evaluations`. It uses the
  system reader on demand for the fixed app-local file. No caller can pass a
  path or SQL. See [Evaluations storage and recovery](EVALUATIONS.md#desktop-upgrades)
  for import checks and retry behavior.

Do not rename these databases/stores, change their versions or key shapes, make
`deleteDataset` atomic across its currently separate transactions, or split
the existing multi-store import transaction without a separately reviewed data
migration. Dataset methods intentionally update their in-memory cache before
the persistence request, matching the existing failure behavior.

Individual dataset edits retain their original request-completion timing.
Workspace writes, evaluation writes and multi-store dataset imports await
transaction completion before acknowledging persistence.
[`utils/indexedDb.ts`](../packages/app/src/utils/indexedDb.ts) observes `idb`'s
additional transaction promise to prevent a request failure from also becoming
an unhandled rejection. Open failures, browser termination and blocking version
changes clear the cached connection so the next operation can retry. Blocking
callbacks close the old handle first. The `fake-indexeddb` tests upgrade actual
legacy schemas and verify that cached handles allow later upgrades.

Per-project editor-view persistence now lives in [`packages/app/src/state/projectEditor.ts`](../packages/app/src/state/projectEditor.ts).

That layer owns:

- `projectEditorStateByProjectIdState`
- `projectEditorHydratedState`

Important nuance:

- this is editor-only state and is not serialized into `.rivet-project`
- it stores exact graph-navigation context plus per-graph canvas positions
- it belongs to the grouped `project` state captured with graph and graph-builder state in the same recovery envelope; hidden visibility requests a flush, and pagehide flushing is best effort, not a synchronous reload guarantee

See [Editor Workspace State](./EDITOR-WORKSPACE-STATE.md#browser-recovery) for
document isolation, legacy import, retry/UI behavior and durability boundaries.

### Execution and data-flow state

Execution state is split between:

- `execution.ts`
- `dataFlow.ts`

`execution.ts` owns remote-debugger config and recording pointers.

Important nuance:

- the persisted debugger config still lives in `execution.ts`
- compatibility booleans like `started`/`reconnecting` are still exposed there for older consumers
- the authoritative runtime socket/session lifecycle now lives in `executorSession.ts`
- remote debugger connect-popup geometry and top-layer z-index are intentionally small and pure in [`packages/app/src/utils/debuggerPanelPosition.ts`](../packages/app/src/utils/debuggerPanelPosition.ts); [`packages/app/src/components/DebuggerConnectPanel.tsx`](../packages/app/src/components/DebuggerConnectPanel.tsx) supplies the button/action-bar rects and should not reimplement clamping math or lower the panel below app overlays

`dataFlow.ts` exposes project-selected lenses into the canonical execution store for:

- last-run data per node
- running graph IDs
- root graph ID
- graph running/paused flags
- selected process page per node

The app now also has a small selector/helper layer for canonical execution-state derivation:

- [`packages/app/src/state/selectors/executionSelectors.ts`](../packages/app/src/state/selectors/executionSelectors.ts)

That layer centralizes:

- selected process/run lookup for paged node output
- node status-to-class derivation (`success`, `error`, `interrupted`, `running`, `not-ran`)
- action-bar run/debugger visibility decisions derived from executor session state

UI consumers such as `ActionBar`, `VisualNode`, `NodeOutput`, `PortInfo`, and the visual-node content renderers should prefer those helpers over recomputing execution semantics locally.

The per-node run data model is rich enough to store:

- input data
- output data
- split-run output data
- start/finish timestamps
- status variants like ok/error/running/interrupted/not-ran

This state directly drives node output rendering and process-page selection in the canvas.

### Graph-view-aware navigation and execution state

The graph navigation stack is no longer just a `GraphId[]` history. It stores graph-view-aware `GraphViewContext` entries from [`navigationActions.ts`](../packages/app/src/domain/graphEditing/navigationActions.ts):

- root graph views use `root:${graphId}` keys
- subgraph views use keys derived from the caller graph and caller node
- two different call sites into the same subgraph definition must remain distinct navigation entries
- backward/forward navigation restores both the graph definition and the graph-view context

`dataFlow.ts` also owns graph-view-aware execution state:

- `currentGraphViewState` derived from the navigation stack
- `graphRunHistoryByViewState`
- `selectedGraphRunByViewState`

This changes the execution selection model in an important way:

- selectors resolve graph runs per view through `getGraphRunsForView(...)`, including the root-view fallback for subgraph history reached from sidebar navigation
- direct graph-view key and executor matches are trusted for explicit "Go to
  subgraph" navigation when they provide multiple runs; a single precise match
  does not hide broader same-graph history, so the execution switcher stays
  available when the sidebar view can see repeated subgraph invocations
- once a run is resolved, node history is filtered by `graphRunId`, not by a stored `graphViewKey`
- if a stored selected graph run becomes stale, selectors fall back to the latest available run for that graph view instead of mixing runs together
- if a node has graph-run-tagged history for other runs but no process for the selected run, the UI shows no data for that node instead of falling back to stale output from another run; untagged legacy records are only reused when the node has no tagged records at all
- per-node process page selections are resolved against the filtered process list, so a page index chosen in one graph run is clamped before another graph run renders
- node history entries carry execution identity such as `rootRunId`, `graphRunId`, and `graphId`, so the app does not reconstruct nested execution identity from array position

The execution UI is now intentionally graph-view-aware:

- `GraphExecutionSelectorBar` selects graph runs for the current graph view
- `NodeOutput`, `PortInfo`, `VisualNode`, and `WireLayer` resolve visible execution data through the current graph view plus selected graph run
- `NodeOutput` keeps the last renderable in-canvas output section alive for a very short replacement grace period when a rerun temporarily clears the selected process or replaces it with a running/no-output record. If new output arrives during that window, the old section is replaced immediately and the new content fades in; if no replacement arrives, the old section is removed without an exit animation. Keep the visibility rules in [`nodeOutputVisibility.ts`](../packages/app/src/components/nodeOutput/nodeOutputVisibility.ts) so the canvas preview and tests agree on what counts as renderable output.
- follow mode only auto-selects `latest` when the current graph view is still following `latest`; explicit historical selections must not be overwritten by later events

### Settings state

`settings.ts` stores:

- API/settings payload (`settingsState`)
- theme
- record-execution toggle
- persisted default executor for the next app start
- node-history retention count
- casing preference
- update preferences/state
- UI preferences such as zoom sensitivity and auto-opening node settings for newly added nodes
- remote debugger default URL

For editor-only creation preferences, legacy/default behavior is intentionally centralized in [`packages/app/src/state/settings.ts`](../packages/app/src/state/settings.ts) via `resolveEditorPreferences(...)`: older persisted settings objects still treat `openNodeSettingsOnCreate` as enabled and `defaultNodeColors` as disabled, and both the settings UI and the add-node command share that resolver so they cannot drift on fallback behavior. When default node colors are enabled, supported node types receive header-only colors through [`defaultNodeColors.ts`](../packages/app/src/domain/graphEditing/defaultNodeColors.ts); this keeps newly created colored nodes aligned with the normal neutral `--node-color-0` skin, where the header is colored but the resting card frame is not.

Important distinction:

- `defaultExecutorState` is the persisted Browser/Node default setting used for the next app start.
- `selectedExecutorState` is the live Browser/Node executor mode used by the run menu, `ActionBar`, `useExecutorSessionCoordinator`, `useGraphExecutor`, and runtime UI context. Its startup value comes from the already-initialized grouped `recoil-persist.defaultExecutor` snapshot through `getStartupDefaultExecutor()`, then `RivetApp` writes that value back into the transient atom so later Settings-modal changes do not affect the already-selected mode for currently open projects.
- `OpenedProjectInfo.executorMode` is per-open-project editor metadata. It is stored in the editor's `projectsState` tab model, never in `.rivet-project` YAML. It can hold Browser, Node, or an external Remote Debugger URL. [`projectExecutorMode`](../packages/app/src/utils/projectExecutorMode.ts) owns the storage shape and sanitization without depending on React hooks, while shared executor URL defaults live under [`domain/execution/executorUrls`](../packages/app/src/domain/execution/executorUrls.ts). `useSyncCurrentStateIntoOpenedProjects` captures the active project mode, `useWorkspaceTransitions` restores it on project switches, and `useRestorePersistedWorkspace` restores it for persisted open tabs on app startup. If a project has no stored mode, restoration falls back to `defaultExecutorState`.
- `debuggerDefaultUrlState` is the persisted external debugger URL default
- the internal executor connection uses `ws://127.0.0.1:21889/internal`
- graph execution settings are normalized separately by [`packages/core/src/api/processSettings.ts`](../packages/core/src/api/processSettings.ts); that resolver owns runtime defaults for app/node/evaluations execution and should not become the owner for editor-only UI behavior, even though the legacy `Settings` object still carries a few editor-facing fields for compatibility
- newer pure-UI preferences that do not need plugin/core settings access, such as app UI font size and graph-list indicator visibility, live in [`packages/app/src/state/ui.ts`](../packages/app/src/state/ui.ts) instead of the legacy `Settings` object

Persistence contract:

- settings/theme/default-executor atoms share the legacy grouped `recoil-persist` storage namespace through `createHybridStorage(...)`; `selectedExecutorState` is intentionally transient, while the active tab's executor choice is persisted separately as opened-project editor metadata
- that grouped settings namespace persists immediately rather than using the heavier debounced graph/project save path
- mount storage-backed atoms only after `initializeStorageGroups` completes. `atomWithStorage(...)` reads synchronously on mount and can otherwise retain defaults for the entire session.
- local preference groups load concurrently with one five-second deadline. Unreadable or stalled groups use session defaults with a warning. Ignore late results and block automatic and explicit writes to those groups until successful initialization. The deadline excludes project, graph and graph-builder recovery and all hosted storage.
- validate saved plugin entries before migration or mounting the plugin loader. A damaged list follows the same preference recovery path. Background chat model discovery logs environment or catalog failures and leaves the editor usable.

### Overlay and UI state

The app also uses other state files such as `ui.ts`, `evaluations.ts`, `promptDesigner.ts`, `userInput.ts`, `plugins.ts`, and `dataStudio.ts` to drive overlay-specific behavior.

## Project Loading and Saving

### `useLoadProject`

`useLoadProject` re-exports [`useActivateOpenedProject`](../packages/app/src/hooks/useActivateOpenedProject.ts),
the shared existing-tab activation owner. It returns immediately for an already
active project (unless an explicit graph target requires navigation). Other tabs
restore validated snapshots without resetting their saved baseline. Missing
snapshot/baseline recovery may prepare provider data, but must not certify unsaved
recovered content as the saved version.

Preparation carries selection cancellation and tab identity/path guards. The
workspace transition then snapshots the departing project and publishes the
incoming project, graph/resource target, navigation, viewport, payloads, path,
Evaluation session and tab state before asynchronously hydrating derived caches.
`lastCanvasPositionByGraphState` is read-only legacy fallback, not a new write target.
Normal activation and explicit authoritative replacement are distinct operations.
See [activation contracts](./EDITOR-WORKSPACE-STATE.md#project-activation-and-content-replacement)
for race/deadline behavior and the host/provider boundary.

[`useWorkspaceTransitions.ts`](../packages/app/src/hooks/useWorkspaceTransitions.ts)
owns the synchronous state transition; [`workspaceTransitions.ts`](../packages/app/src/utils/workspaceTransitions.ts)
owns pure planning. A handled transition failure returns `false`, so external tab
and modal effects must branch on completion rather than assuming success.

### `useLoadGraph`

Current sequence:

1. save the current graph back into the project when it represents a real persisted graph
2. cleanup old graph atom families if changing graph IDs
3. replace `graphState`
4. clear selection, historical state, and read-only mode
5. optionally push onto graph navigation history
6. restore last viewport or center on the graph

This hook is the authoritative graph-switch path.

Current architectural update:

- `useLoadGraph` now delegates the shared sequencing to the workspace transition layer
- viewport restoration/centering decisions are derived from transition output rather than repeated inline logic
- current-graph persistence rules now live in [`packages/app/src/utils/currentGraphSave.ts`](../packages/app/src/utils/currentGraphSave.ts) instead of inline "is this graph empty?" checks
- empty graphs are still persisted when they already belong to the project; only the detached `emptyNodeGraph()` placeholder is skipped

### `useSaveProject`

Current behavior:

- saves the current in-memory graph back into the project before persisting
- builds the persisted project payload from the latest Jotai store values at call time rather than relying on render-time snapshots
- persists an existing graph even if the current edit reduced it to zero nodes and zero connections
- uses `saveProjectDataNoPrompt` when the loaded project has a path and the active IO provider can actually save that target without prompting
- falls back to save-as when needed
- flushes the application-local Evaluations library before project persistence when needed, but never embeds suites, datasets, baselines, runs, or recordings in the saved project
- keeps the current open-project tab metadata intact when save/save-as updates the project's persisted path
- shows slow-save toast feedback for large saves

Current architectural update:

- `useSaveProject` is now a thin adapter over the workspace transition layer
- the transition layer owns graph-to-project syncing and the split between save-in-place and save-as
- `useSaveCurrentGraph` now reads Jotai state at invocation time, so save/save-as and graph-switch transitions do not depend on stale render-closure graph data

### Shared workspace transition layer

The app now has a dedicated workspace transition layer under:

- [`packages/app/src/hooks/useWorkspaceTransitions.ts`](../packages/app/src/hooks/useWorkspaceTransitions.ts)
- [`packages/app/src/utils/workspaceTransitions.ts`](../packages/app/src/utils/workspaceTransitions.ts)

Responsibilities are split intentionally:

- `workspaceTransitions.ts` holds pure transition planning and reusable workspace-state helpers
- `useWorkspaceTransitions.ts` binds those transitions to Jotai state, static-data persistence, viewport updates, and optional path-based IO

This matters for future work because it keeps path-based persistence concerns separate from the in-memory workspace flow that a future browser client would also need.

Current boundary:

- load-project, graph-switch, save/save-as, and new blank/template project initialization all reuse this sequencing
- blank-project initialization now goes through the same transition layer with a real project-owned default graph instead of loading a detached placeholder graph into `graphState`
- graph switching now always routes current-graph persistence through `useSaveCurrentGraph` and `currentGraphSave.ts`; the helper decides whether to skip only the detached placeholder graph
- tab presentation/reordering lives in project-selector modules; shared workspace-host hooks own close/fallback and cleanup, while `useSyncCurrentStateIntoOpenedProjects.ts` mirrors active metadata/snapshots
- active-tab metadata syncing uses [`resolveSyncedOpenedProjectFsPathOptions`](../packages/app/src/utils/openedProjects.ts) to avoid copying a loaded path that is already owned by a different open project. This protects new blank/template project creation from showing the previously active project's file path during async load transitions.
- exact remembered editor view is resolved through `projectEditorState.ts`, synced by `useSyncCurrentProjectEditorState.ts`, and boot-restored by `useRestorePersistedWorkspace.ts`
- boot restore is intentionally view-only: it rehydrates navigation/camera state for the already-loaded project instead of re-running full `loadProject(...)` side effects
- save/save-as acknowledge the actual provider write and reconcile only that captured generation; browser checkpointing follows separately, with automatic retry and an unsaved-work warning rather than a false Save failure
- save payload assembly reads the latest `projectState`, `loadedProjectState`, and current graph data from the Jotai store at call time, which avoids stale render-time state during explicit save actions
- external UI state that depends on a completed load, such as adding an opened-project tab or closing the new-project modal, must stay outside the transition layer and only run after `loadProject(...)` resolves `true`
- `loadProject(...)` handles/logs its own transition failures and returns `false` instead of throwing for those transition-stage errors, so callers should branch on the boolean result rather than assume success after awaiting it

## File I/O and Runtime Abstraction

The app has an IO abstraction under `src/io/`:

- `TauriIOProvider`
- `BrowserIOProvider`
- `LegacyBrowserIOProvider`

That abstraction is used so the same app code can work in:

- Tauri desktop mode
- browser environments with File System Access saves
- fallback browser flows

The app also keeps separate provider abstractions for datasets, audio, and related execution-time services through React providers.

For standalone desktop projects, [datasets.ts](../packages/app/src/io/datasets.ts)
replaces the final `.rivet-project` suffix case-insensitively or appends
`.rivet-data` to an extensionless name. Other extensions are rejected.
Bundles read the files declared in their manifest.

Desktop Save and Save As prepare the project and dataset export before either
write. The native scope check verifies file identity off the UI thread and
rejects directories, broken links and two names for the same file. An empty
export clears an existing sidecar without creating a new one. The writes are
separate, so a disk error during the second write can leave the project ahead
of its data. Report failure and keep the project dirty until both writes succeed.

Browser file reads intentionally keep a standard hidden `<input type="file">` fallback through
[`packages/app/src/io/browserFileInput.ts`](../packages/app/src/io/browserFileInput.ts). Embedded browsers can expose
`showOpenFilePicker()` while blocking `FileSystemFileHandle.getFile()`, so graph/recording imports and binary/text file
reads should not depend on file handles.

`BrowserIOProvider` is more capable only for project files:

- save-as uses `showSaveFilePicker()` and remembers the returned project file handle
- opening a project first tries `showOpenFilePicker()` so browsers that support writable handles can later save in place
- browser File System Access project pickers intentionally omit `types.accept` filters for `.rivet-project`, because Chromium rejects hyphenated extensions in picker filter metadata even though the suggested filename and actual project filename can still use `.rivet-project`
- because the browser picker cannot filter `.rivet-project`, selected handle names are validated before deserialization. Non-project selections fail with a clear project-file error instead of opening a second picker or trying to parse files such as `.rivet-data` as projects.
- project opening never requests `readwrite`; remembered project handles are save-in-place targets, and the browser may ask for write permission only when `Save project` writes back to that handle
- if the browser file-handle picker is unavailable, project opening falls back to the shared `<input type="file">` path. Once a handle has been selected, Rivet does not open a second fallback picker; read failures are reported directly so users do not accidentally open through upload-only mode and lose save-in-place.
- `Save project` writes back without a file picker only when a remembered project file handle exists; otherwise the shared save flow falls back to save-as
- provider capability checks such as `canSaveProjectDataNoPrompt()` are called as provider methods, not detached functions, because browser providers may keep save-target state in private instance fields
- remembered browser project handles use internal per-handle paths ending in the filename, so same-named project files do not collide while project tabs can still display the readable filename

The browser provider intentionally does not implement the full `PathBasedIOProvider` interface, because remembered project
file handles should not make arbitrary file-browser editors or runtime file-node path reads look available in browser mode.
The legacy browser provider uses download links for saves and the same shared input helper for reads.

## Platform Capability Boundary

The app now has an explicit platform adapter layer under:

- [`packages/app/src/utils/platform/core.ts`](../packages/app/src/utils/platform/core.ts)
- [`packages/app/src/utils/platform/shell.ts`](../packages/app/src/utils/platform/shell.ts)
- [`packages/app/src/utils/platform/app.ts`](../packages/app/src/utils/platform/app.ts)
- [`packages/app/src/utils/platform/window.ts`](../packages/app/src/utils/platform/window.ts)
- [`packages/app/src/utils/platform/dialog.ts`](../packages/app/src/utils/platform/dialog.ts)
- [`packages/app/src/utils/platform/fs.ts`](../packages/app/src/utils/platform/fs.ts)
- [`packages/app/src/utils/platform/path.ts`](../packages/app/src/utils/platform/path.ts)
- [`packages/app/src/utils/platform/http.ts`](../packages/app/src/utils/platform/http.ts)
- [`packages/app/src/utils/platform/updater.ts`](../packages/app/src/utils/platform/updater.ts)

Responsibilities are now split by capability rather than by current desktop implementation:

- `core.ts`: environment detection and native command invocation
- `shell.ts`: external URLs, commands, and sidecars
- `app.ts`: app lifecycle/version helpers
- `window.ts`: window handles and global shortcuts
- `dialog.ts`: open/save dialogs
- `fs.ts`: filesystem reads/writes
- `path.ts`: app data/log paths plus cross-platform path helpers used by revision/project flows and plugin installation paths
- `http.ts`: native/browser HTTP helpers
- `updater.ts`: update checks, updater status, install, and event subscription

This is an architectural boundary, not just a file split:

- product hooks/components should depend on the narrow capability they need
- direct `@tauri-apps/api/*` imports are isolated to the platform adapter modules
- browser-safe code paths can continue to import app logic without taking a broad desktop-only dependency at top level
- the browser app build also aliases the deprecated `@google-cloud/vertexai` path to a stub so browser bundles do not pull in node-only Google auth SDKs
- the old `nativeApp.ts` compatibility barrel has been removed, so new desktop integrations must choose a capability-specific module instead of reintroducing one broad native import surface

Startup update checks are best-effort. If the configured release feed is missing or temporarily unavailable, the app logs the failure and continues without showing an error toast. The explicit Settings > Updates > Check for updates now action still reports updater failures so release-feed problems are visible when a developer or user asks for a manual check.

## Execution architecture

[useGraphExecutor](../packages/app/src/hooks/useGraphExecutor.ts) selects
execution for the owning project. The editor captures the graph, references,
settings and static data for a run. The active tab can change without moving
the run, its abort controller, inputs or execution results.

| Path | What the editor owns |
| --- | --- |
| Browser | Run Core in process. Yield to the browser during long sequences and keep event subscriptions alive through terminal cleanup. |
| Internal Node | Start the desktop sidecar or use the host's `executor.internalExecutorUrl`. Correlate requests, settings and replies to the owning session. |
| External Remote Debugger | Attach to a running host. Preserve observed root identity, ancestry and historical replay. A manual disconnect ends the attachment. |
| Playback | Read the recording locally with its captured definitions and occurrence identities. Keep playback separate from the live executor. |

Use [execution coordination](EXECUTION-COORDINATION.md) for preparation,
admission, runtime binding and cleanup. [Identity and snapshots](EXECUTION-IDENTITY-AND-SNAPSHOTS.md)
covers cross-tab observations. [Data flow](EXECUTION-DATA-FLOW.md)
covers run selection, split output and playback. The
[verification checklist](EXECUTION-REFACTOR-ACCEPTANCE.md) covers cross-host
changes.

### Desktop sidecar lifecycle

- sidecar stdout/stderr is treated as sidecar telemetry, not as a renderer error boundary. The packaged executor can write Node warnings and provider failure logs to stderr during otherwise correctly handled graph failures; [`packages/app/src/hooks/executorSidecarRuntime.ts`](../packages/app/src/hooks/executorSidecarRuntime.ts) records byte-count debug telemetry only and relies on the websocket protocol events above to drive UI state. The app-executor process also installs top-level `unhandledRejection` and `uncaughtException` handlers so late provider/stream failures after websocket startup are recorded instead of terminating the sidecar after the graph failure has already been sent as a request-scoped executor error. Startup-phase top-level failures still terminate the sidecar so broken startup does not masquerade as a healthy executor.
- sidecar startup readiness is intentionally stronger than process spawn. [`packages/app/src/hooks/executorSidecarRuntime.ts`](../packages/app/src/hooks/executorSidecarRuntime.ts) waits for the app-executor's `Rivet app executor websocket listening` stdout marker before reporting the sidecar as started, so the renderer does not connect while the spawned process is still binding the internal websocket. A missing marker is a startup failure: the sidecar process is killed and Node-mode startup is left not-ready instead of treating the timeout as permission to connect to `127.0.0.1:21889` and producing repeated refused websocket attempts.
- Release native listeners on reload, including registrations that resolve after unload. [tauriCleanup](../packages/app/src/utils/platform/tauriCleanup.ts) tracks unlisten callbacks. [useExecutorSidecar](../packages/app/src/hooks/useExecutorSidecar.ts) detaches streams and terminates the child on page unload.

- worker isolation does not introduce a new timeout or cancellation contract. Graph cancellation remains the processor-level behavior; the sidecar worker runner only prevents safe Code execution from monopolizing the executor's main event loop.

## Core Runtime Boundary

The desktop app still depends heavily on `@valerypopoff/rivet2-core`, but `GraphProcessor` is less monolithic than before.

Package-boundary rule:

- app code imports core through `@valerypopoff/rivet2-core`; direct `packages/core/src/...` imports are blocked by the shared ESLint config
- if app UI needs to share runtime semantics with core, promote a deliberate core export first rather than coupling the app to core's file layout
- generic app-only utilities should live under `packages/app/src`, not under core
- the app's Vite config intentionally aliases `@valerypopoff/rivet2-core` to [`packages/core/src/index.ts`](../packages/core/src/index.ts) during app dev/build, so dependencies introduced by browser-reachable core source may also need dependency visibility from [`packages/app/package.json`](../packages/app/package.json). This is why Chat v2's OpenAI-compatible provider SDK and its `zod` peer are listed in both core and app: core owns the runtime import, while app visibility keeps Vite/PnP source resolution working in development.

Relevant current seams in core:

- [`packages/core/src/model/NodeExecutionPlanner.ts`](../packages/core/src/model/NodeExecutionPlanner.ts)
- [`packages/core/src/model/SubprocessorBridge.ts`](../packages/core/src/model/SubprocessorBridge.ts)
- [`packages/core/src/model/GraphProcessor.ts`](../packages/core/src/model/GraphProcessor.ts)

Current architectural detail:

- `GraphProcessor` remains the public evented execution surface
- graph-topology and scheduling helpers have been extracted into `NodeExecutionPlanner`
- child-processor event/lifecycle wiring has been extracted into `SubprocessorBridge`

## Plugin Architecture in the App

### `useProjectPlugins`

This hook is the main app-plugin loading pipeline. `RivetApp` mounts it so app-installed plugins are available even before a specific canvas operation needs them.

Current sequence:

1. read persistent app-installed specs from `appPluginSpecsState`
2. seed `pluginsState` with one loading entry per spec
3. start a generation-tracked async load pass so stale completions from an older plugin set cannot overwrite the current UI state or active editor registry
4. call `assembleRegistry(specs, loadPlugin)` from core's `RegistryAssembly.ts`; this creates a fresh built-in registry and loads each plugin via a caller-provided loader
5. mark per-plugin success/failure in app plugin state as results arrive, including the runtime plugin object
6. ignore the finished result completely if a newer generation has superseded it
7. show aggregated failure toasts for the active generation
8. publish the assembled registry into `projectNodeRegistryState`
9. bump the plugin refresh counter

Supported load paths (inside the `loadPlugin` callback):

- built-in plugin via `resolveBuiltInPlugin(id)` from the core plugin catalogue
- URI plugin via dynamic import, with initializer resolution that tolerates wrapped `default` exports from CJS/ESM interop
- package plugin via `useLoadPackagePlugin`, using the same initializer-resolution behavior after loading the installed module

This matters for refactors because node availability in the editor is rebuilt from app-installed plugin specs, while project YAML plugin specs are derived later from node usage. The generation guard is part of the behavioral contract now: plugin retries or rapid app-plugin changes must not let an older async load pass replace newer plugin state or the active editor registry. The `assembleRegistry()` helper is shared with the sidecar, so registry construction logic stays in one place. Keep `RegistryAssembly.ts` independent from the built-in plugin catalogue; plugins such as Gentrace depend on execution APIs, so importing the catalogue from registry assembly reintroduces import cycles.

### Project plugin derivation

Projects still serialize plugin usage through the existing `Project.plugins` field. The UX no longer lets users add or delete that list directly.

[`packages/app/src/utils/pluginUsage.ts`](../packages/app/src/utils/pluginUsage.ts) derives project-used plugin specs by scanning all project graphs, the active unsaved graph, and library nodes, asking the current registry which plugin owns each node type, and mapping the runtime plugin id back to the app-installed `PluginLoadSpec`.

[`useSyncProjectPluginsFromGraphUsage`](../packages/app/src/hooks/useSyncProjectPluginsFromGraphUsage.ts) keeps the Project sidebar in sync. Save, browser run, and Node/remote upload paths also derive specs before serializing or sending the project so newly added plugin nodes are not lost to a render-timing race.

If every project node type is known to the current registry and none belongs to a declared plugin, that declared plugin is treated as stale and is removed from the derived project plugin list, even if the plugin is not installed in the app. If the current project contains unknown node types, existing declared specs are preserved because those nodes may belong to a missing, removed, or failed plugin and Rivet cannot prove the plugin is unused yet.

### Missing app plugins

[`MissingAppPluginsModal`](../packages/app/src/components/MissingAppPluginsModal.tsx) derives the current project graph-used plugin specs through `pluginUsage.ts`, then compares that derived list with `appPluginSpecsState`. Missing specs are shown with explicit Install buttons. Do not compare raw `project.plugins` in the modal, because old or externally generated project YAML can contain stale plugin declarations for projects that no longer use those plugin nodes.

Opening a project does not automatically install its declared plugins into the app. If the user closes the modal, the project stays as-is and unknown plugin nodes continue to render through the existing unknown-node fallback.

### Settings plugin pages

The plugin browser/install surface lives in the Settings modal rather than as a top-bar workspace overlay.

Current structure:

- app-level install/search state stays in [`packages/app/src/components/settings/pages/PluginsCatalogPage.tsx`](../packages/app/src/components/settings/pages/PluginsCatalogPage.tsx)
- catalog rendering lives in [`packages/app/src/components/pluginsOverlay/PluginCatalog.tsx`](../packages/app/src/components/pluginsOverlay/PluginCatalog.tsx)
- per-plugin row rendering lives in [`packages/app/src/components/pluginsOverlay/PluginCatalogItem.tsx`](../packages/app/src/components/pluginsOverlay/PluginCatalogItem.tsx)
- install/log modals live in [`packages/app/src/components/pluginsOverlay/PluginInstallModals.tsx`](../packages/app/src/components/pluginsOverlay/PluginInstallModals.tsx)
- loaded plugin configuration and failed-plugin retry UI live in [`packages/app/src/components/settings/pages/PluginsSettingsPage.tsx`](../packages/app/src/components/settings/pages/PluginsSettingsPage.tsx), exposed as the `Plugins settings` tab

The Add action writes to `appPluginSpecsState`, not to the current project. The catalog's Installed marker therefore means "installed in this Rivet app." Installed catalog rows expose a Remove action that deletes the matching app plugin spec; non-catalog specs installed through the manual package/missing-plugin flows are listed separately in Settings > Plugins with the same Remove behavior and participate in plugin search by spec label/id. Removing an app plugin updates editor availability, but project YAML remains usage-derived: specs are dropped once all node types are known and unused, and existing specs are preserved only while unknown node types prevent Rivet from proving plugin ownership.

A project only receives the plugin in YAML after one of that plugin's node types appears in one of its graphs.

This keeps plugin search/install orchestration separate from the catalog UI, plugin configuration UI, and modal UI, which makes later changes to install flows or Settings presentation easier to review.

## Node settings

[NodeEditor](../packages/app/src/components/NodeEditor.tsx) coordinates
the panel, variant and test flow. Use the [settings ownership contract](MONACO-EDITOR-SURFACES.md#node-settings-ownership)
for dispatch, pending edits, Monaco lifecycle, preview and focus. Reuse the
default controls and grouped fields before introducing a custom editor.

- Resolve documentation links through `nodeDocumentation` and measure the
  actual action bar when placing the editor. Keep title, color and description
  metadata separate from runtime configuration. Respect split-run mode and
  input-driven overrides.
- Define defaults and port semantics in Core. A code field can represent a
  callback body, expression, interpolation template or full program. Select
  a language and AI helper consistent with the node's runtime contract.
  See the [interpolation reference](../packages/docs/docs/user-guide/variables.md).
- Use the shared [Chat](LLM-CHAT-V2-CONTRACT.md) and
  [Decision AI](CLASSIFIER-NODES.md) contracts for model, profile, tool
  and structured response editors. Keep provider catalog refresh in the
  editor. Runtime execution uses the saved configuration.
- Reuse the app font and wheel scaling preferences. Keep node settings and
  fullscreen output font scopes independent. Size the panel with a drag
  preview, then signal layout to mounted Monaco editors on commit.

### Dynamic ports and connection recovery

Use Core's interpolation input definitions for discoverable template ports.
[Connection recovery](../packages/app/src/domain/graphEditing/editNodeConnectionRecovery.ts)
compares the old and new live node during an edit. Preserve unambiguous
renames and companion ports. Once a port disappears, restore by its saved
identity. A collision must not replace a new connection.
[Graph boundary renames](../packages/app/src/domain/graphEditing/graphPortRenamePropagation.ts)
also affect callers. Capture external graphs in the edit command for undo
and redo. Clear recoverable connections on history or node removal.

- the shared app editor in [`packages/app/src/components/editors/StringListEditor.tsx`](../packages/app/src/components/editors/StringListEditor.tsx) owns the add/delete controls plus the handle-only drag UI; node definitions opt in through metadata instead of rendering bespoke reorder UIs
- the shared `StringListEditor` also owns the small interaction rules for that UI: newly added rows autofocus their text field, definitions can provide `newItemDefault` for new rows, and reorder handles stay hidden for single-row lists so non-reorderable states do not show dead drag affordances
- connector-preserving list edits flow through [`packages/app/src/domain/graphEditing/stringListPortBinding.ts`](../packages/app/src/domain/graphEditing/stringListPortBinding.ts) plus [`packages/app/src/commands/editNodeWithConnectionsCommand.ts`](../packages/app/src/commands/editNodeWithConnectionsCommand.ts), so the editor UI can reorder/rename rows without scattering node-specific connection-remap code
- `Code` input ports stay value-derived because the runtime API is name-based (`inputs.foo`), while object-field output ports persist an independent stable ID/key binding. `Destructure` and `Match` likewise use stored stable output IDs, so a supported output rename can preserve connector identity independently from its displayed label or lookup key
- `Destructure` path rows use `newItemDefault: '$.'`, so the shared add button starts new JSONPath entries at the JSONPath root without changing existing saved paths
- legacy `Destructure` / `Match` projects without stored stable id arrays convert lazily on first relevant list edit; there is no graph-wide migration pass on load

Code edits also prepare `codeNew.data.inferredOutputFields` (plus the legacy
`inferredOutputKeys` fallback) before reconciling connections. The preparer
first merges partial editor data into the live node, then analyzes that complete
source. Valid source replaces the visible key set; invalid source preserves the
prior successful bindings and last valid source. Source and metadata share the
command snapshot, so inline/fullscreen edits, merged edits, undo/redo, and
save/reload keep output ports consistent. A single unique direct-object
property-key edit such as `foo` to `foo1` carries its existing output ID and
wire forward; reordering fields also preserves IDs. Multiple field changes,
repeated branch keys, and edits outside the property token are intentionally
ambiguous and do not rename a connection. Removed fields enter the bounded
retired-binding set so recreating the exact key still uses ordinary exact-ID
wire recovery. Library-source edits use the same preparer before linked
instance reconciliation, so an eligible Code field rename retains its wires in
every instance.

## Output rendering

[`NodeOutput`](../packages/app/src/components/NodeOutput.tsx) connects canvas
state to the [inline](../packages/app/src/components/nodeOutput/NodeInlineOutput.tsx)
and [fullscreen](../packages/app/src/components/nodeOutput/NodeFullscreenOutput.tsx)
surfaces. Use the [canvas guide](CANVAS-INTERACTIONS.md#node-output-surfaces)
for card layout and [wire interaction](CANVAS-INTERACTIONS.md#hover-panning-and-wire-bends).

| Change | Owner |
| --- | --- |
| Choose a process page, warning, error, generic or custom body, label and copy format | [`nodeOutputViewModel.ts`](../packages/app/src/components/nodeOutput/nodeOutputViewModel.ts) |
| Apply the selected render policy to the body | [`renderNodeOutputBody.tsx`](../packages/app/src/components/nodeOutput/renderNodeOutputBody.tsx) and [renderer props](../packages/app/src/components/nodeOutput/nodeOutputRendererTypes.ts) |
| Display a data type | [`RenderDataValue`](../packages/app/src/components/RenderDataValue.tsx), [dispatch map](../packages/app/src/components/renderDataValue/createDataValueRendererMap.tsx) and [scalar renderers](../packages/app/src/components/renderDataValue/createScalarRenderers.tsx) |
| Show structured results and source | [`StructuredNodeOutput`](../packages/app/src/components/nodes/StructuredNodeOutput.tsx) and the node's renderer |
| Fold an editor group, diagnostic output or activity row | [`CollapsiblePanel`](../packages/app/src/components/CollapsiblePanel.tsx) or its always-visible `StaticPanel` variant |
| Select and navigate output pages | [`NodeOutputPager`](../packages/app/src/components/nodeOutput/NodeOutputPager.tsx) and [page navigation](../packages/app/src/components/pageNavigation.ts) |

### Canvas previews and large values

Use [the preview mode resolver](../packages/app/src/components/nodeOutput/nodeOutputPreviewMode.ts)
for both generic and custom renderers. A non-compact renderer can still be
showing a preview.

| Surface | Behavior |
| --- | --- |
| Compact | Show the first visible port. Code and Expression omit the structured shell. |
| Hover | Keep the preview bounded. Hover never enables **Load Full Value**. |
| **Unfold output** | Use `full` for regular values. Keep large stored values bounded and offer explicit loading. |
| Fullscreen | Start with `expanded-preview`. Allow large-value actions through `allowLargeStoredValueActions`. |

Share [text truncation](../packages/app/src/utils/textPreview.ts) across
ordinary and reference-backed values. Put the ellipsis on its own line.
Long, plain-string function results use the same preview as their corresponding
tool output. Preserve normal chat rendering for other roles, mixed arrays,
short results and multipart content. Hide empty function-call lists.

Suspend offscreen collapsed outputs when the canvas requests it. Keep an
explicitly expanded output mounted. [Content state](../packages/app/src/components/nodeOutput/NodeOutputContentState.tsx)
owns the fade on initial mount and brief replacement grace during reruns.
Replace a visible body immediately. Keep inline clicks inside the action bar
so they cannot initiate canvas gestures or leave hover controls stuck.

[`nodeStyles.ts`](../packages/app/src/components/nodeStyles.ts) positions
actions absolutely. The floated exclusion area reserves only the text lines
next to the buttons. Keep output stacks in block layout with child margins.
Adjust action size and placement with `--node-output-actions-*` and the
reserved area with `--node-output-action-exclusion-*`. Keep the active hit
target stable across hover. Process and LLM history share the picker layout.
Put actions below a visible history row so both navigation buttons stay usable.

The output divider carries status. Success uses a green marker, running uses
the primary divider, skipped nodes use dashes and failed or interrupted
outputs use the [error tokens](../packages/app/src/colors.css). The root
document mirrors the app theme so portals and scrollbars inherit the same
colors. Frozen tinting stays on the canvas.

### Values, errors and duration

Filter warnings and `__internalPort_*` with [output port visibility](../packages/app/src/utils/outputPortVisibility.ts).
Use the same rule in copy projections and [numeric split ordering](../packages/app/src/components/nodeOutput/splitOutputEntries.ts).
An empty or hidden split map must not hide a real final value. Show the
definition title where available. A single fullscreen output falls back to
**Output**. A single inline preview needs no label.

[Renderer styles](../packages/app/src/components/renderDataValue/renderDataValueStyles.ts)
own section spacing, array counts and per-item rails. Fullscreen headers
include copy actions and textual word and character counts. Skip counts for
media and blobs. Display explicit `any` values containing JavaScript
`undefined` as literal `undefined`, including individual `any[]` items and
large-value previews. Keep the projection cycle-safe. Missing or malformed
data wrappers still use the defensive fallback.

Code, Expression, JS Filter, JS Map and Extract Object Path render their
diagnostics even on failure. Branch on `data.status.type` because an error
message can be empty. Show the error and location before parsed source. On
success show the result first. Code and Code (legacy) share location parsing.
[Source display helpers](../packages/app/src/components/nodes/parsedSourceDisplayUtils.ts)
decide visibility without executing code. The node renderer chooses result
ports and labels. The shared shell owns the section gaps and parsed-source
block.

[`NodeRunDurationMeta`](../packages/app/src/components/nodeOutput/NodeRunDurationMeta.tsx)
shows total duration and individual finished process or split durations.
Avoid a second selected-process line. Pass the setting into pure helpers.
`nodeOutputVisibility.ts` controls duration-only terminal surfaces. Subgraph,
Call Graph, referenced aliases and legacy Chat already expose duration ports.
A renderer hiding these ports must handle scalar and split metrics itself.
Keep `durationMs` and `splitRunDurationMs` out of value and JSON copy.

Diagnostic folds open temporarily for fullscreen search and reset when the
source value changes. Settings remember manual folds by node type and editor
key. Run Activity uses invocation identity. Keep its header and rows on the
same grid tracks even when the shared panel styles load later.

### Fullscreen controls and resizing

Mount `FullscreenNodeOutputModalRenderer` at the stable app shell outside
the canvas and project branches. React events and focus locks follow their
owner through a portal. Subscribe to plugin changes there and clear the
selected node on graph change or project close. Run all hooks before empty
page and error returns.

Keep the [toolbar](../packages/app/src/components/nodeOutput/FullscreenNodeOutputToolbar.tsx)
opaque at its 16px inset. Disable dynamic keylines that shift content. Let the
modal body own both scroll axes. **Wrap lines** starts enabled on each open.
**Render Markdown** temporarily disables the switch and preserves its previous
value. Use [sanitized Markdown](#rich-text-trust-boundary) and the Markdown
prose styles only for rendered strings. Pass wrapping explicitly to Monaco.
Wrapping and decoded-string previews must leave copy and export data intact.

[`FullScreenModal`](../packages/app/src/components/FullScreenModal.tsx) owns
horizontal resizing. Keep the shell and positioner outside fixed-width hosted
modal rules. Store edge percentages in `fullscreenOutputModalBoundsState`.
[Clamp](../packages/app/src/utils/fullScreenModalBounds.ts) the visible width
to at least 360px or the viewport width on smaller screens. Preserve stored
percentages as the window shrinks. Listen for resize only while open and
resizable. Capture one primary pointer and edge. Settle on release, cancel or
lost capture. Restore cursor and selection styles on unmount.

- A click advances one page. Ctrl/Cmd-click jumps to the first or last
  fullscreen process or chunk page. Inline paging stays incremental.
- [Keyboard navigation](../packages/app/src/components/nodeOutput/fullscreenOutputKeyboardNavigation.ts)
  handles Page Up/Down for adjacent response items and Home/End for modal
  limits. Bind to the mounted root and body and rebind after an empty page.
  Focus the root once. Preserve native text-entry, select and Monaco keys.
  Repeated keys advance from the current animation destination. Wheel, touch
  or pointer input cancels the animation.

### Fullscreen search and folding

[Search state](../packages/app/src/components/nodeOutput/useFullscreenOutputSearch.ts)
captures Ctrl/Cmd+F while the modal is open. Search only the selected process
page, including its split results. [Match construction](../packages/app/src/components/nodeOutput/fullscreenOutputSearch.ts)
uses rendered text and registered providers so Markdown, folded blocks and
large values have the right offsets.

1. Match using whole-string lowercase text. Map ranges back to original
   offsets even when lowercasing expands a character. Keep provider ranges
   ordered and non-overlapping. Include virtual line breaks for rendered
   `<br>` elements. Distinguish repeated displays of the same stored ref.
2. Clearing the active result preserves other matches. Empty or unmatched
   queries clear every highlight. For a large value, [the outer provider](../packages/app/src/components/renderDataValue/useLargeStoredValueFullscreenSearch.ts)
   searches restored text, loads the [contiguous chunk](../packages/app/src/components/renderDataValue/largeStoredValueChunks.ts)
   containing the match and delegates only its visible range to Monaco.
3. Reveal the Monaco match immediately, then [check visibility again](../packages/app/src/components/nodeOutput/fullscreenOutputSearchViewport.ts)
   after two frames. Account for the sticky toolbar and center hidden matches
   in the modal. Anchor oversized matches at the visible top.

[`FoldingCodeBlock`](../packages/app/src/components/renderDataValue/FoldingCodeBlock.tsx)
uses a read-only Monaco model in fullscreen with its own font-size scope.
Keep model text synchronized when a full value replaces a preview. Update
height only when visible content height changes. The [JSON preview](MONACO-EDITOR-SURFACES.md#json-string-preview)
stays read-only and portals both controls to the document body. Suppress
only the known ResizeObserver loop warning in [global error handling](../packages/app/src/utils/errorHandling.ts).

### Restore, copy and export

Use the shared execution-data utilities for output, Run Activity, test case
copy, prompt hydration, cost calculation and preload. They separate
[sanitization](../packages/app/src/utils/executionDataSanitization.ts),
[reference lifetime](../packages/app/src/utils/executionDataStorage.ts),
[preview](../packages/app/src/utils/executionDataPreview.ts) and
[restoration](../packages/app/src/utils/executionDataReaders.ts).

Restore the original payload before serialization. [Copy value](../packages/app/src/utils/executionDataCopyValue.ts)
uses the displayed representation, including explicit `undefined`. Keep
generic projections in `executionDataCopy/` and node-specific
`getCopyValueData` overrides in [the descriptor projectors](../packages/app/src/utils/nodeOutputCopyValueProjectors.ts).
JSON export uses the stored value. [Copy actions](../packages/app/src/components/nodeOutput/nodeOutputCopyActions.ts)
own clipboard access and error reporting.

## Tauri Backend and Native Integration

Rust code lives under [`packages/app/src-tauri/`](../packages/app/src-tauri/).

The Tauri layer currently supports:

- dialogs and filesystem access
- environment-variable access
- plugin package extraction
- packaging external binaries
- updater configuration

The Tauri config currently includes sidecar/external-bin setup for:

- `app-executor`
- bundled `pnpm`

This app therefore depends on both frontend code and packaging/runtime config being kept aligned.

Current boundary expectation:

- Tauri-specific implementation details stay behind `src/utils/platform/*`
- app-level orchestration, workspace flows, and execution-selection logic stay platform-neutral where possible
- a future browser client should be able to reuse those higher-level layers while swapping the capability adapters

### Hosted editor

Embed the [host entrypoint](../packages/app/src/host.tsx) and
[styles](../packages/app/src/host.css) together. Use the public workspace
handle for saves, clean-state acknowledgments and project replacement.
The editor owns its provider tree and executor session. The wrapper owns
persistence and policy. See [host lifecycle](HOSTED-WEB-APP-CONTRACTS.md#hosted-editor)
and [editor bridge](studio-server/editor-bridge.md) for callbacks, project
activation, error handling and recovery.

## Rich-Text Trust Boundary

Project text, plugin metadata, runtime output, user-input questions, and model
responses are untrusted rich text. App components render Markdown through
`useMarkdown`/`renderMarkdown`, whose default path runs Marked output through a
DOMPurify allowlist shared with hosted minimal web apps. The policy permits normal
Markdown structure and safe links while removing scripts, active elements, event
attributes, inline styles, SVG, and unsafe protocols. Direct `marked(...)` calls and
new raw HTML sinks are rejected by
`scripts/checks/check-rich-text-sinks.mjs` unless the file is an audited renderer
owner. `LargeStoredValuePreview` is one such owner: it receives the branded,
sanitized result of `useMarkdown` when a user loads a long string value, so the
full-value and ordinary-output paths preserve the same boundary. `trusted-static`
is reserved for checked-in constant prose; project or execution content must
never use it.
