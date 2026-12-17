# Canvas Interactions

Canonical ownership guide for graph canvas selection, ports, connections, and
resource canvases.

## Interaction Owners

- `NodeCanvasViewport` renders nodes and applies selected execution-page status.
- `WireLayer` renders connections and connection comparison/hover/bend state.
- `useNodeCanvasInteractions` owns pointer/keyboard canvas gestures.
- `domain/graphEditing` owns pure connection, port, and variadic-reorder mutations.
- `useEditNodeCommand` and related command hooks are the undoable mutation boundary.

Do not mutate graph arrays directly from node body controls. Canvas controls use the
same commands as settings editors so undo/redo, connection recovery, comparison, and
serialization remain aligned.

## Node Output Surfaces

Inline output is part of the node card, not a detached panel. For a node with several
recorded runs, `NodeOutputMultiProcess` places the run pager and the selected output
inside one `.multi-node-output` surface. The pager remains separated from the selected
output by the normal output divider, but the outer multi-run surface alone owns the
bottom corners and clipping. Do not restore an extra `.node-output.multi` wrapper
around the selected output: it creates a rounded pager card followed by a visually
detached output section.

The shared scalar renderer displays boolean values in a code-style span in both
inline node output and the full-output modal, using the same theme-aware
background as the Match case body's **Output value** code badge.
Strings containing `true` or `false` keep their normal string presentation.
Array items and inferred booleans use the same renderer; copying and execution
values are unchanged.
`fullscreen-output-search-paging.spec.ts` checks both output surfaces using
actual Boolean and Text node runs. Boolean badge colors must match the Match
case badge; string outputs stay plain.

## Node Body Previews

Text-like node-card bodies use core's `buildNodeBodyPreview(...)` formatter. It shows no more than 15 source lines, clips each source line at 240 characters, and caps the resulting preview at 3,000 characters with an ellipsis when content is omitted. This is presentation-only: the node data and editor retain the complete value. Prompt keeps its compact role header but sends its bounded prompt text through the same `ColorizedNodeBody` renderer, Markdown/interpolation language, and wrapping rules as Text. Tool's core `getToolNodeBodyPreview(...)` limits its combined name/description preview to 14 source lines: the header separator uses the remaining Text-height line. Its app-level `ToolNodeBody` presents `Name: <toolname>` using the LLM field-label color, followed by the standard LLM-style separator and the same `ColorizedNodeBody` renderer, monospace metrics, zero preformatted margin, and wrapping rules as Text. Do not route these previews through rendered Markdown or independently reapply preview limits: that reintroduces formatting and height mismatches.

## Connection Mode

### Connection highlighting

`WireLayer` increases visible connection strokes to 1.5x their normal width while
the existing `highlighted` state is active, including node hover and selection.
Clearing that state restores the normal width. Specialized styles set the baseline
through `--wire-stroke-width` so they do not override the highlight multiplier.
Ordinary and paired tool wires use 1px, unpaired tool wires use 2px, and comparison
styles use 3px unless overridden by the paired style. Hit areas, bend handles and
fixed-size directional markers keep their own sizes. Route geometry is unchanged.

### Hover, panning and wire bends

[`NodeCanvas`](../packages/app/src/components/NodeCanvas.tsx) keeps the parent
node hovered while the pointer is on a port. Port-specific highlights and
tooltips use `hoveringPort`. Keep `PortInfo` pointer-transparent so that a
repositioned tooltip cannot take hover away from the port.

[`WireLayer`](../packages/app/src/components/WireLayer.tsx) uses a transparent,
non-scaling SVG hit stroke per rendered wire and one hovered connection key.
Avoid scanning all graph curves on pointer movement. Hit paths remain pan
surfaces. Accept SVG `Element` targets in the pan handler.

- A small click on the ghost circle adds `NodeConnection.bendPoint` at the
  canvas-space pointer. A drag pans the canvas without adding a bend.
- Drag or double-click the bend handle to move or clear it through
  `useSetConnectionBendPointCommand`. Read-only and historical views keep
  the handle visible and pointer-transparent.
- [Gesture thresholds](../packages/app/src/components/nodeCanvas/connectionBendInteraction.ts)
  control ghost visibility and click versus drag. [Wire geometry](../packages/app/src/components/nodeCanvas/wireGeometry.ts)
  splits the visual path. A bend leaves connection identity, execution,
  comparison and port validity unchanged.

### Connection visibility during pan/zoom

`getRenderableWireCandidates` tests cached, canvas-space route bounds, not the
visibility of endpoint nodes. A wire may cross the viewport with both nodes far
outside the node-virtualization padding. `prepareWireVisibility` invalidates on
connection, node or measured-port changes; pan/zoom only converts the live client
viewport and tests the existing bounds. Missing nodes still exclude a connection.
`wireEndpoints` owns the measured/fallback endpoint lookup and weakly cached port
keys shared by culling and drawing. The visibility layer must not import the React
wire component or editor state just to obtain endpoint geometry.

Drawing, marker sampling and culling share `wireGeometry`'s path primitives.
Cubic control-hull bounds conservatively enclose forward/backwards curves and
each authored bend segment. These are deliberately not exact intersections:
some off-screen curves may remain mounted, but a visible curve must not disappear
because its straight endpoint chord misses the viewport. The obsolete straight-line
clipper and its chord-only tests are retired. A 16-client-pixel plus
16-canvas-unit gutter preserves hit targets, paired lanes and arrow decorations.
Do not replace this with endpoint-only filtering or sampled-curve rejection.

Explicitly revealed Data Bus routes and dragged bend routes retain their forced
visibility exception; pending drag wires bypass this static filter. Comparison
and execution styling remain separate from visibility, and no saved graph data
is changed. The existing all-wire suppression at zoom <= 0.15 remains intentional.
Unit matrices cover route bounds, measured/fallback positions, stale geometry,
missing nodes, forced routes, ordering and multiple coordinate transforms.
`wire-viewport-culling.spec.ts` verifies actual paths while panning, zooming,
resizing, leaving the route completely off-screen and returning to it.
The browser assertions check actual on-screen SVG samples after both zoom
directions and each gesture, not only mounted path counts. The real hook lifecycle
test also proves camera-only renders reuse the endpoint snapshot and result-list
identity, while measured ports, fallback node positions, bends and node removal
invalidate the correct geometry.

Include vertical crossings, curves that return from outside the right edge
and authored bends. Assert visibility after each gesture, including paths
whose endpoints are both off-screen.

Established non-warning ports use a subtly stronger gray fill from
`--node-port-connected-bg`, mixed from the neutral fill and border so it adapts to
both themes. Borders and labels stay neutral; connection presence controls the
existing label emphasis and interaction state, not the active accent color.
Connected-label emphasis uses opacity only; the retired accent-color token is
removed rather than retaining unused theme overrides.
Only the destination input gets a yellow fill and dark-yellow border when the declared
output type needs coercion or is incompatible. Output ports never inherit warnings
from their consumers.
Warnings are advisory: they do not remove wires, block connection creation, affect
execution, or add serialized metadata.

`getConnectedInputWarnings(...)` reuses the drag compatibility checker and indexes
each source's output definitions once per projection. `useInputConnectionWarnings`
owns a component-local derived atom created by the canvas selector layer and subscribed
to raw canvas endpoint definitions (types, not display-only Passthrough labels),
including plugins, linked nodes and Subgraph boundaries. It uses the rendered
surface's connections rather than importing active-graph edges into decorative
Node library surfaces. Missing definitions remain neutral. Removing/rewiring an
edge or changing either endpoint's settings recalculates the warning; no warning
cache or new atom family needs lifecycle cleanup.

The existing `PortInfo` hover popup explains yellow inputs using
`getConnectedInputWarningDetails(...)`, the same projection that supplies warning
IDs. It labels the connected source type as "Actual input" and shows the expected
input type, distinguishing conversion ("Rivet will convert it") from incompatible
types. These are declared types, not types inferred from execution values.
The type row is labeled "Expected data type:" for inputs and "Data type:" for
outputs; both labels include the colon and use a normal inline space before the
value, not a grid-column gap. Generic "Input"/"Output" headings are omitted
(case-insensitively); meaningful port names and IDs are retained.
The popup fits its content within the viewport; removing the old fixed-width
columns must not squeeze ordinary type values onto a second line.
Names, descriptions and warning prose wrap at 350px, including unbroken IDs;
the viewport cap includes padding and borders. The port heading and description
sit outside the definition list, whose grouped rows pair each label with its value.
The browser regression covers a long unbroken port name without truncation or
horizontal overflow as well as the ordinary single-space type row.
The hover-only derived atom follows live endpoint changes without a persistent
cache. Missing definitions and compatible connections have no warning explanation.
During a wire drag, the existing prospective-connection hints retain precedence.

While dragging, unrelated established ports retain their gray or warning styling;
connection presence alone must never apply active colors. Unconnected candidate
inputs keep the preview borders: compatible green, coercible yellow, incompatible red.
The current closest drop target takes precedence over an established warning while
it is being considered for a new connection. The shared `Port` owns this precedence;
regular, Loop, conditional and Data Bus presentations use its neutral connected
styling. Data Bus output-count text likewise stays legible on a neutral port.
Ordinary hover highlighting remains independent of connection warnings. The
`port-connection-warnings.spec.ts` CI/browser scenario verifies real connection
creation, disconnection and undo/redo as well as neutral idle colors and drag
preview precedence and warning hover explanations, plus midpoint hover, selection
and unselected dragging.
Selector tests cover live types, linked sources, unavailable
definitions, Subgraph boundary changes and self-connections without mutating wires.

Connection mode survives canvas pan/zoom and keeps its pending wire attached to the
pointer. It exits on successful connection, right-click canvas, consumed Escape, or
click outside the canvas. Existing connections are removed only by the intended
left-click/reconnect path; right-click must not disconnect them.

Wire hit testing uses a wider invisible interaction path rather than expensive
geometry work in JavaScript. Bend points are graph connection metadata and older
Rivet versions ignore them while still rendering the underlying connection.
Persisted bend handles use neutral port fill/border colors unless selected, when
they use the active fill/dark border. Hovering or dragging an unselected handle
does not activate its color. Unselected creation ghosts are neutral too.

Before a wire is created or rewired, `useDraggingWire` validates the complete
proposed topology. It rejects any connection that would leave an enabled
**Start Async Branch** subtree invalid: a Graph Output in the subtree, a route
back into the trigger, or an input from outside the subtree. It shows the
matching runtime-style warning instead of saving the wire. The pure traversal
lives in `domain/graphEditing/connectionValidation.ts`. Disconnect the invalid
wire first when repairing a malformed graph. Runtime validation remains the
defense in depth for serialized graphs and non-editor callers. When a persisted
graph, stale frozen output, or preload state reaches one of those runtime
checks, the root execution error is shown as a deduplicated editor toast as
well as in the failed run. This is deliberately limited to `Start Async
Branch` safety messages: ordinary node failures remain node-local so an editor
run does not produce a global toast for every failed node. Browser execution
and Node/remote executor transports use the same classification even though
the latter serializes errors with one or more `Error:` prefixes. The same
targeted toast is also emitted from a node error when the unsafe state is only
known during execution, such as a frozen async trigger. Its later wrapped root
error is not toasted a second time.

## Tool Continuation Connections

[`toolContinuationWireState.ts`](../packages/app/src/components/nodeCanvas/toolContinuationWireState.ts)
uses core's graph-level `resolveToolContinuationConnections(...)` result to decorate the
ordinary persisted connection from LLM Chat `Tool Calls` (`function-calls`) to
Delegate Tool Call `Tool Call` (`function-call`). A valid continuation wire uses
two thin, parallel lanes to communicate the runtime request/response relationship:
the forward lane has an arrowhead at the Delegate end and the return lane has one
at the LLM end. It animates while any Delegate process in the selected graph run
is running; the selected process page still owns the displayed inputs, outputs,
and success/error styling. This aggregate running rule also drives node-header
running chrome, so a faster last-started parallel call cannot make the Delegate
look idle while an earlier sibling is still active. Idle lanes and arrowheads
retain the ordinary wire color; hover and active execution apply the normal
primary highlight to both the lanes and their arrowheads. Respect
`prefers-reduced-motion`, and for bent connections put markers only on the two
outer segment endpoints. Project Compare remains visible on valid continuation
wires: added, changed, and removed wire colors also color the matching arrowheads
while the two lanes remain thin. Ambiguous continuation styling has higher
priority and stays red and dashed in every comparison state.

Paired lanes are normal-offset from samples of the same wire geometry; do not
translate their endpoints. Endpoint translation makes the two Bézier curves
converge and diverge, while normal offsets keep their separation constant along
the rendered route. The first and last normals follow the wire's horizontal
port tangents exactly, so a steep or short route still begins and ends on its
own port.

Ambiguous eligible connections are red and dashed rather than silently choosing
a Delegate. The hover title explains that auto-continuation requires exactly one
connected Delegate. These visuals do not add a connection kind to project data:
turning off tool use or auto-continuation, disabling an endpoint, or changing the
connection makes the same stored wire ordinary again. Enabling **Run per item**
on LLM Chat also keeps the wire ordinary because split-run continuation is not
upgraded in this iteration.

The connected Delegate's persisted `assistant-message` output is presented as
`Message` and requires no editor toggle.
The context-menu freeze policy uses the same continuation resolution and
disables freezing that Delegate, because frozen replay cannot participate in the
live request/response loop. Keep wire styling, freeze eligibility, and runtime
behavior derived from the shared resolver so they cannot disagree. Editor
callers must resolve linked Node library instances before this analysis,
matching graph preprocessing at runtime: `WireLayer` uses
`effectiveNodesByIdState`, while context-menu policy resolves the current
graph's prefab instances with the current project.

Persisted graphs can also contain stale connections whose input or output port
no longer exists. Core preprocessing removes those edges before choosing the
first effective input connection. The app's
`definitionValidConnectionsState` derives the same port-definition-valid view
for the wire, graph-aware node editors, and context-menu policy; do not resolve
continuation semantics against raw serialized connection order. The selector
caches input/output port-id sets once per endpoint node during each evaluation,
so validating many edges on one variadic node remains linear in the number of
ports and connections rather than repeatedly scanning the same definitions.
Canvas surfaces with connections disabled, such as Node library editing, keep
their own local connection list instead of combining decorative nodes with the
active graph's definition-valid connections.

## Streaming Watch Connections

Connection-topology diagnostics use the visible **Watch streaming** and
**Stop watching streaming** node names. Renaming either node in the UI should
update these diagnostics and their graph-editing tests together.

[`streamingOutputWatchWireState.ts`](../packages/app/src/components/nodeCanvas/streamingOutputWatchWireState.ts)
derives a second, intentionally simpler visual treatment for the ordinary
definition-valid connection into an enabled **Watch streaming** node's
`Streaming Output` (`stream`) input. The base wire remains a single ordinary
one-way wire, but short copies of the existing continuation arrowhead repeat
from the source toward Watch along its rendered Bézier route. They communicate
that partial snapshots can cross this one edge many times; they do not turn the
connection into a second kind of serialized edge or add any reverse flow.

`getRepeatedWireArrowMarkerSegments(...)` samples the same path geometry used
by the wire, including stored bends and fixed-rail endpoint directions, then
spaces short marker paths by arc length. Do not place arrows from only the
overall endpoint vector: on a curved or bent wire that makes an arrow point
away from the actual data direction. The marker paths reuse the existing
comparison-aware SVG arrow definitions, so added and changed connection states
and ordinary active highlights retain the wire's color. The source-to-Watch association is
derived from the effective, definition-valid graph and disappears when the
Watch node is disabled or the input is no longer its `stream` port. Invalid,
disabled, and comparison-removed connections stay visually ordinary.

## Data Buses

`dataBus` is a dedicated topology-only node. It uses paired `inputN` /
`outputN` channels in the saved graph, but it never receives an ordinary
`GraphProcessor` invocation. `compileDataBusTopology(...)` expands each
populated channel into an independent direct provider-to-consumer dependency
before definitions, cycle detection, and scheduling run. Reusing a later output
on a separate channel therefore does not make an earlier consumer wait for it.
Async-branch validation and graph dependency/reachability discovery use those
same compiled effective connections, so unrelated channels cannot create a
false async path or a false Delegate Tool Call linkage.

Tool-continuation branch safety keeps a separate complete preprocessed
connection view for cycle detection. It must include valid edges shadowed by
the scheduler's one-provider-per-input projection, so a persisted self-loop
cannot be hidden merely because another connection currently supplies that
input.

Each Data Bus channel accepts at most one provider and any number of consumers.
An absent provider remains visible and repairable but creates no dependency;
duplicate providers and relay-only cycles fail preprocessing with an actionable
error. Relay validation and source resolution are iterative and memoized, so a
large valid relay chain cannot overflow the JavaScript stack or repeat the same
source walk for every receiver. Data Bus nodes cannot be disabled, conditional, split, frozen, or
variant-driven because these are execution concepts and a bus has no execution.
Preflight compilation failures are emitted through the root processor `error`
event before normal graph-start events, so every executor can surface the
configuration error. A Data Bus cannot be preloaded/frozen or selected as a
run-from or run-to target, nor can dependency inspection target it, including
through a Node Library instance: those APIs must address an executable provider
or consumer instead. Preload and dependency-inspection entry points resolve the
authored Node Library source directly and deliberately do not seed a reusable
runtime plan before referenced project boundaries have been loaded; a later
real run always preprocesses against the complete reference set.
If hand-edited project data puts one of those execution settings on a
dedicated bus, the canvas shows its ordinary card and the node editor exposes a
single repair action that clears the incompatible settings without changing its
title, geometry, or connections.
Passthrough has no Data Bus presentation mode and the editor does not convert a
Passthrough into topology. Designers add the dedicated Data Bus node explicitly.
Passthrough port IDs remain the serialized `inputN` / `outputN` pairs, but the
canvas I/O projection gives each connected pair a display-only semantic label.
It prefers the original upstream output title and follows the matching input/output
slots through Passthrough nodes and Data Bus channels, including mixed relay chains.
Data Bus ports use the core channel parser and renderability guard. For an
output-only repair slot, it uses a downstream
input title only when every resolvable destination agrees. Missing definitions,
conflicting fan-out, multiple providers, and relay cycles keep the numbered
fallback. The projection uses preview connections so labels update while wiring,
classifies linked nodes from their resolved source type, indexes connections once
per projection, and never recursively asks an I/O selector to resolve another
Passthrough or Data Bus node. An input-origin rewire retains the original label for its
source node until a replacement connection is committed,
matching the existing dynamic-port stability rule. Both the raw and display
projection atom families are cleared with deleted nodes and graph transitions.
New Passthrough nodes persist a 190px default width. The ordinary add-node
command adds its established 30px canvas margin, so a newly added Passthrough
renders at 220px—15px wider than its former 205px default. The width remains
ordinary persisted node geometry, so existing projects retain their saved
layouts without a migration.
Because a Data Bus is rendered as a rail instead of a movable node card, the
content area of its settings exposes a compact, top-aligned **Delete Data Bus**
action instead of mounting the empty default node editor. The global-controls
header deliberately does not contain that destructive action. Deletion uses the
ordinary node-deletion command, so it removes incident connections, clears
editor/execution state, and participates in undo history. Data Bus settings do
not offer type conversion. When the same editor is hosted by the Node Library,
the action delegates to the library's existing usage-guarded prefab deletion
instead of mutating the active graph.

New projects persist `dataBus` with ordinary `NodeConnection` records:

```yaml
'[bus]:dataBus "Shared values"':
  outgoingConnections:
    - output1->"Receiver" input
```

The provider is another ordinary connection into `input1`. Sparse channels are
valid, bounded by the shared Data Bus port limit, and output-only channels stay
visible as **Missing provider**. Deserialization performs the only remaining
legacy cleanup step: it discards a retired `data.renderAsDataBus` flag and keeps
the node as an ordinary executable Passthrough, regardless of its execution
settings. It never converts that node into a dedicated Data Bus. Runtime
topology compilation and canvas presentation recognize only the explicit
`dataBus` type; directly constructed or hand-edited Passthrough data cannot
re-enable the retired mode.

`DataBusRail` always renders one pinned, full-width row per Data Bus immediately
below the project tabs. A Data Bus never switches to a floating shelf or waits
for content measurement before reserving space. Each bus retains its own panel
row; rows stack vertically in graph order rather than flattening several buses
into one strip. Every row begins at the live right edge of an open left sidebar,
while its bus content remains centered in the remaining width. The
`dataBusFullRowCountState` atom records the number of reserved rows, and
`getDataBusFullRowsHeight` is the shared height calculation used by both root
layout CSS and canvas coordinate conversion. The complete stack reserves real
vertical space: the canvas surface, node editor, borders, notices, and top
controls all move down and the usable canvas height shrinks by one fixed row
height per bus. `GraphBuilder` itself keeps the full viewport height while the
canvas is shifted and shortened inside it; this ensures absolutely positioned
sibling panels use the window bottom and do not subtract the bus-row stack a
second time. The left sidebar remains beside the rows instead of moving below
them. Each full-width row is the panel surface; the centered bus content has no
independent card border, radius, shadow, or background. Channel overflow remains
horizontally scrollable while its scrollbar stays visually hidden, including
while a wire drag exposes larger port hit targets. A vertical wheel gesture over
an overflowing channel list is translated to horizontal scrolling; wheel events
over the rail never pan or zoom the canvas.
Each populated channel labels `<source node>` and `<source output>` on separate
lines so more channels fit within the available rail width. The source-node
line is a smaller uppercase heading, separated slightly from the output label.
Its tooltip retains the combined `<source node> / <source output>` form. The
channel exposes the normal input port for rewiring, exposes the paired output
port for adding receivers, and shows the receiver count. Those existing
channels scroll only in the space between the fixed Data Bus header and a fixed
**Connect new** terminal input. That terminal input is the next Data Bus
channel with no paired output yet; pinning its presentation does not change its
connection topology.
New channels append after the existing rail items even when the next available
input reuses a lower channel number. Drag a populated channel's label to reorder
it within its own bus; Alt+Left/Right on a focused label performs the same move.
The insertion edge previews the drop, and scrolling at the rail's edges exposes
off-screen items. Ports remain dedicated wire-drag targets. Reordering is a
single Undo/Redo command and is disabled on read-only/command-disabled canvases.
Drag-over admission requires this group's active drag and the Bus payload type;
drop also verifies the exact bus/channel payload. An interrupted drag therefore
cannot let an unrelated later text/file drop reorder a channel. Stale targets and
unchanged moves are ignored by the shared ordering helper without a graph write.
Drag-leave checks that the related target is a DOM Node before calling
`contains`: descendant transitions keep the insertion indicator, while leaving
for a Window or no target clears it without an exception.
Channel positions are stored in `visualData.dataBusChannelOrder`, independently
of paired port IDs and execution topology. V4 serialization preserves this
optional field; older projects keep their existing numeric presentation until
edited. Linked buses use their instance's order, never their library source's.
Connection/rewire commands snapshot existing active positions before appending
a new channel. Disconnection filters inactive entries for display without
erasing their positions, so Undo can restore a removed channel; reusing that
vacant ID later appends the new item instead. No render-time graph writes occur.
Data Bus IO derivation is sparse: it emits definitions only for channel indices
that still have a provider or receiver, plus the first unused input index for
**Connect new**. A pair therefore disappears as soon as both sides are
disconnected, without renumbering surviving connections or recording a
render-time graph mutation. The group-presentation model defensively filters
fully empty non-terminal channels as well. Rail ports are absolutely positioned
with their centers on each pair's lower boundary and a reserved transparent
gutter contains the lower half of each circle. They remain ordinary measurable
and interactive ports without consuming label-grid columns or requiring
overflow that could introduce rail scrollbars. The receiver count is likewise
removed from the label grid and rendered as a non-interactive overlay inside the
output port, leaving the two-line provider label the channel's only in-flow
content with dedicated clearance above the pair's lower boundary.
The settings action selects the hidden node and opens
its ordinary node editor (or the library source when the bus is a linked Node
Library instance). Search selection and project-comparison node styling
remain visible on the shelf.
Go-to-node navigation recognizes a renderable bus and loads/selects its graph
without panning to the hidden node card's saved spatial coordinates.
The rail is not a spatial node card, so its root deliberately suppresses
right-click context menus across groups, padding, and full-row background.
The canvas's keyboard context-menu shortcut (`Space`) applies the same target
guard, so a pointer resting over a bus rail cannot open a blank-canvas menu.
Shift-click still delegates to normal node selection, preserving
multi-node copy/delete behavior without making the viewport-fixed group
draggable.
The header is shrinkable and title text is ellipsized, so an unusually long
Data Bus title cannot push the fixed **Connect new** control out of the
available row.
`createDataBusTopology(...)` is the canvas-scoped, preview-connection
interpretation boundary. It indexes data-bus provider and consumer endpoints,
per-channel connections, normal-port antenna references, active channel keys, and each
connection's bus-channel membership exactly once. `DataBusRail`, `NodePorts`,
and `WireLayer` consume that same topology rather than each rescanning the graph
connections. `buildDataBusGroupPresentation(...)` then combines that stable
topology with the rail group's _live_ `useCanvasNodeIO(...)` definitions. The
definitions intentionally stay reactive: plugin, prefab, and variadic-port
changes must update the rail without rebuilding a stale canvas snapshot.
During an input-origin rewire, the temporarily removed original edge therefore
disappears from the provider label, receiver count, antenna presentation, and
wire suppression together instead of leaving a stale radio marker behind the
live drag wire.

Data-bus presentation is enabled only on connection-enabled graph canvases.
Connection-disabled surfaces such as the Node library builder keep the Data Bus
card visible, even though graph canvases render its fixed rail; this
preserves access to the source node in editors that do not expose graph wiring.

Hidden buses are excluded from box-selection, viewport culling, node drag and
duplicate groups, and alignment operations. Their saved `visualData` is kept
only as an editor fallback position; fixed-rail interaction must not mutate
that invisible spatial footprint.

`dataBusModel.ts` owns pure topology and per-group presentation derivation;
`useDataBusRailLayout(...)` publishes the always-pinned row count, and
`dataBusRailStyles.ts` owns the rail CSS. `WireLayer` suppresses a
bus provider or consumer wire only after that exact connection exists in the
definition-valid persisted connection set. The in-progress `draggingWire`
therefore stays an ordinary visible wire. A drag whose source or current drop
target is a Data Bus channel is drawn in the same short-lived fixed overlay as
revealed bus routes, above the rail; normal drags remain in the ordinary wire
SVG. `NodePorts` derives antenna metadata
from the shared topology's memoized endpoint index. Port rendering performs a
direct lookup instead of rescanning every graph connection for every visible
port. Ordinary wires and router-mast antennas can coexist on one source port. Each
mast leaves the port horizontally into the free canvas before angling outward;
input and output ports mirror the same geometry. Linked Node library instances
use their resolved node behavior. For a direct bus-to-bus connection, the same
index lets either rail channel highlight its related channel without rendering
a wire between the two fixed groups.
Hovering a rail channel (or one of its antennas) temporarily reveals every
definition-valid provider and consumer wire for that channel and every
transitively relayed Data Bus channel, using the saved connection geometry.
At a rail port, the temporary path uses a downward endpoint tangent instead of
the horizontal tangent used by normal node ports, so its curve enters the
canvas below the fixed shelf rather than protruding along the shelf. Every
revealed segment uses the active wire color, and
the corresponding normal-node antennas are hidden until the hover ends, so the
wire temporarily replaces rather than overlaps the radio presentation. A
multi-hop `Data Bus A -> Data Bus B -> Data Bus C` route therefore reveals in
full when any linked channel is hovered. Explicitly revealed connections bypass
ordinary viewport candidate and line-clipping culling for the duration of that
hover, so off-screen provider/consumer endpoints do not leave a broken partial
route. Those
hover-revealed wires are visual-only: they do not gain a bend handle or wire
hit target because any persisted bend would vanish again when the hover ends.
Only those temporary wires move into a fixed viewport overlay above the bus
rail. The ordinary wire SVG remains below nodes and canvas controls. The
overlay reapplies the canvas root's client offset before the normal pan/zoom
transform, so its endpoints stay attached in pinned full-width and
sidebar-shifted rail layouts without being clipped by the canvas viewport.

A zero-movement output-port click always starts the normal pending-wire gesture,
even if another rail input lies inside the drop-target proximity radius. Only a
moved pointer gesture may connect during that initial
press-and-release; the subsequent click-to-connect gesture remains unchanged.

The rail is viewport-fixed, while SVG wires are drawn in canvas coordinates.
`useNodePortPositions` measures rail port rectangles and converts their client
centres into canvas coordinates. `useCanvasPositioning` includes the reserved
full-row Y offset in both conversion directions, so viewport-fixed bus ports,
the shifted wire SVG, pointer interactions, and zoom anchors share one origin.
`useViewportBounds` likewise reports the canvas root's real client rectangle.
A graph fit, focused-node fit, or go-to-node action uses the same reserved top
inset, so the target is centered in the remaining canvas rather than underneath
the fixed row.
A rail-only measurement refreshes on every pan/zoom so project-comparison wires
remain attached to the viewport-fixed rail, while ordinary node ports avoid a
full DOM measurement on every idle canvas movement. A scoped capture listener
schedules the same refresh when horizontal shelf or channel scrolling moves a
rail port. Live node and wire drags continue using the full measurement pass.
Established bus wires have no hit path or bend handle while hidden; their
existing bend metadata remains serialized and reappears if the node is converted
to an ordinary Passthrough.
Rail-only class/style changes such as selection and hover are ignored by the
layout mutation observer; actual size changes remain covered by ResizeObserver.

Project Compare is an intentional exception to established-wire suppression:
added or changed bus connections render as their normal comparison-colored
wires to the rail, and removed connections keep the existing removed-wire
path. Connection changes must not disappear merely because their steady-state
canvas representation is an antenna.

## Selection And Navigation

Connection bend handles participate in Shift-marquee selection alongside nodes.
Only an authored, visible bend whose center falls inside the rectangle is selected;
ghost points and hidden/synthetic Data Bus wires are not selectable. Clicking a bend
does not select it; double-click still removes that bend. Dragging an unselected
bend moves it alone. Dragging a selected bend or node moves the selected group.
Blank-canvas clicks, graph-command mode changes (including recording/read-only
views), and project/graph changes clear bend selection. Selection is session-only
and never serialized into the project.

`selectedConnectionBendsState` scopes endpoint-keyed selections to the project file
path plus project/graph IDs (including copies sharing IDs) and filters deleted bends.
`connectionBendSelection.ts` owns rectangle geometry and immutable position updates.
`WireLayer` bend handles use the same
DndContext and `useDraggingNode` session as nodes; there is no separate mousemove
drag loop. Preview changes are transient. `moveNodeCommand` records node and bend
positions together so one Undo/Redo restores the entire move. Existing connection
serialization persists bend coordinates without changing topology. Alt-node-drag
keeps its existing duplication behavior; original selected bends are not moved.
While Ctrl/Cmd-dragging a Comment, authored connection bends whose coordinates lie
inside that Comment also move with the comment. Bend membership is geometric rather
than endpoint-based: a wire may cross the Comment boundary while its bend is still
part of that visual group. The same bounds include edge-touching bends, follow live
Ctrl/Cmd press/release during a drag, and are committed with the node move as one
Undo/Redo operation. Unbent wires and bends outside the Comment remain unchanged.
Midpoint-only drags do not enable node-drag port measurement or all-wire rendering:
the active bend keys are forced through normal wire virtualization so long wires
remain visible without paying the cost of a full node drag.

Both kinds of handle share `nodeDragInteraction.ts` Shift locking: the dominant
axis is selected from initial Shift movement, held while Shift remains pressed,
and released immediately when Shift is released. Deltas are relative to each
item's initial position and converted through canvas zoom. Cancellation discards
previews; read-only graphs and changed graph/project identities cannot commit a
stale drag.

Shift drag-selection accumulates groups while Shift remains held. Page Up, Page
Down, and Home navigate graph/resource history through the shared workspace target,
including Node library. Fit-to-content has a maximum zoom so one or two nodes do not
fill the viewport.

## Node Library Canvas

Node library reuses normal canvas behavior where meaningful: settings close on
canvas click, alignment tools, selection, Alt-drag duplication, port display, and
viewport restoration. Ports are decorative and cannot create connections. Copying
normal graph nodes into the library creates supported reusable library nodes;
copying linked instances back as sources is blocked.

## Subgraph Graph Picker Paths

Subgraph graph pickers share `SubgraphTargetControl` in the node body and settings
panel. External selections render structured project/graph segments with the
editor's chevron SVG between them, rather than a literal `>` character. The icon
uses a tight viewBox and cap-height sizing (with an em fallback), stays visible
when long segments ellipsize, and is hidden from assistive technology. Plain-text
option labels and tooltips use `/`; search text and saved target IDs are unchanged.
`subgraph-bundle-scope.spec.ts` checks both surfaces, icon sizing and selection.

For same-project graphs, the closed selector displays only the graph name,
without hierarchy indentation. Folder icons and depth padding belong to the
dropdown rows, in both the node body and settings panel.

Subgraph graph menus allow up to 800 pixels instead of the Select default of
300. Automatic placement constrains the list to available space before adding
scrolling. This applies to local hierarchical graphs and cross-project targets;
other graph selectors retain their existing default. Browser coverage includes
long lists in the settings panel on tall and short viewports.

Open tall menus dismiss on viewport resize through the select's normal blur
handler, preserving the selected graph and clearing stale search/placement state.
Only open menus subscribe to resize events; closing or unmounting removes the
listener. Browser coverage shrinks the viewport while each menu is open, then
reopens it and verifies that the last option remains reachable. It also checks
full-path search and keyboard selection, retaining menu indentation while both
closed controls display the selected graph name without indentation.

## Tests

Use pure graph-editing tests for connection recovery, drag actions, variadic reorder,
and bend-point persistence. Use focused browser/visual tests only for hit targets,
pointer capture, portals, or layout that pure geometry cannot prove.
`connectionBendSelection.test.ts` covers rectangle direction, grouped offsets,
identity preservation, restoration, and stale/deleted bend protection.
`connection-bend-selection.spec.ts` exercises mixed marquee selection, group
movement from node and bend handles, Ctrl/Cmd Comment-bend enclosure, Shift
locking, Undo/Redo, click behavior, and persisted coordinates through mocked
workflow storage. Run it with the
repository observer and `PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0`.
Data Bus compilation and scheduler behavior belong in
`packages/core/test/model/DataBusTopology.test.ts`; provider/consumer
classification and wire-suppression eligibility belong in
`packages/app/src/components/nodeCanvas/dataBusModel.test.ts`.
`dataBusChannelCommands.test.ts` covers append, reused IDs, provider replacement,
linked buses and Undo/Redo without touching wire identities. Core serialization
and prefab tests cover file round trips and instance-local positions.
`data-bus-order.spec.ts` verifies live connections, native dragging, cross-bus
drop rejection, unrelated drops after an interrupted drag, keyboard reorder,
descendant/non-DOM drag-leave targets, Undo/Redo and reopening the saved project
file in a clean browser session. Command tests also cover receiver-only channel
repair and rewiring, preserving positions while appending newly active slots.
Bus ordering and Passthrough label browser specs are registered in the explicit
CI shard inventory. Isolated relay fixtures stub configuration, the evaluation
library and the project tree, so they also work against static CI serving.
