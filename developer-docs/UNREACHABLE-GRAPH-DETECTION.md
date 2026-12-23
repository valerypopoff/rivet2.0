# Graph reachability

The graph list distinguishes definite and possible execution paths from
unreachable graphs. Finding a stored ID alone cannot establish reachability.
Some nodes only carry references, and dynamic calls can select a graph at run
time.

## Code owners

- [`packages/app/src/utils/graphDependencyDiscovery.ts`](../packages/app/src/utils/graphDependencyDiscovery.ts)
  owns ordered connection indexes and the closed built-in dependency resolvers.
  It resolves node library instances before indexing both call targets and
  Data Bus connections so a linked Subgraph follows its current definition.
- [`packages/app/src/utils/graphReachability.ts`](../packages/app/src/utils/graphReachability.ts)
  owns roots, definite/dynamic propagation, plugin diagnostics, and final
  reachability buckets.
- [`findAutoDelegateGraphCandidate(...)`](../packages/core/src/model/nodes/toolCallDelegation.ts)
  is the shared runtime/analysis exact-then-contains name matcher. Its caller
  deliberately owns graph identity: runtime uses metadata IDs, while analysis
  uses serialized project-map keys.
- [`templateProjectGraphIds.ts`](../packages/app/src/utils/templateProjectGraphIds.ts)
  identifies stored local targets in node data and variants, including
  disabled nodes. Template and clipboard copies remap these links in the
  graphs and any copied library definitions. Graph Builder checks the same
  fields before removing a helper. A Subgraph with
  a target project keeps its external ID even if a local graph shares it.

## Root Set

Feature semantics are rooted at `project.metadata.mainGraphId` plus every valid
same-project graph selected by a web-app Button or Chat action, and concrete
targets of enabled Tool-to-`Delegate Tool Call` paths anywhere in the project.

Button and Chat actions can launch graphs directly. A Tool can reach a named
handler without storing its graph ID, so the analysis also scans enabled
Tool-to-delegate paths.

An eligible LLM Chat `Tool Calls -> Delegate Tool Call` connection may be
interpreted bidirectionally by auto-continuation at runtime, but it remains an
ordinary persisted connection and does not add a new graph-reachability edge
kind. Reachability still starts from the connected Delegate's configured manual
handlers/fallback or its provable auto-delegate Tool-name matches. The continuation
return value goes back to the LLM node within the same graph run; it does not
select another graph by itself.

Important mismatch:

- `coreCreateProcessor(...)` errors when no main graph is configured
- `GraphProcessor` only falls back to `project.metadata.mainGraphId` when constructed without an explicit graph id
- `RecordingPlayer` still falls back to the first graph when `mainGraphId` is missing

That runtime inconsistency is now surfaced as a warning in the reachability helper rather than silently copied into the feature semantics.

## Reachability Buckets

- `definitely reachable`: graph identity is statically known from serialized project data
- `dynamically reachable`: the graph can be executed, but the graph identity is resolved at runtime
- `unreachable`: not reachable from the configured Main Graph, a web-app action, or a valid Tool-delegation target under the supported analysis rules

Important interpretation:

- this is **potential execution reachability**
- a reachable graph is not guaranteed to execute on every run
- disabled executor nodes are ignored
- control-flow proof is intentionally out of scope

## Source-Of-Truth Matrix

| Mechanism                                                | Role                      | Edge kind                  | Static target? | Dynamic behavior                                                          | Cross-project? | Notes                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------- | -------------------------- | -------------- | ------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SubGraphNode` without `targetProjectId`                 | Executor                  | `direct-static`            | Yes            | No                                                                        | No             | Stored `data.graphId`                                                                                                                                            |
| `SubGraphNode` with `targetProjectId`                    | Executor                  | `cross-project`            | Yes            | Saved-latest or published target project                                  | Yes            | Never mark a coincident current-project graph ID as referenced or reachable                                                                                      |
| `LoopUntilNode`                                          | Executor                  | `direct-static`            | Yes            | No                                                                        | No             | Stored `data.targetGraph`                                                                                                                                        |
| `CronNode`                                               | Executor                  | `direct-static`            | Yes            | UI suggests dynamic, runtime is static today                              | No             | `useTargetGraphInput` exists, but `process()` still uses stored `targetGraph`                                                                                    |
| `DelegateFunctionCallNode` manual handlers               | Executor                  | `direct-static`            | Yes            | Handler chosen at runtime from a static set                               | No             | Counts only when an enabled node has a live, runtime-selected `function-call` input; `handlers[]` and `unknownHandler` are stored graph IDs                      |
| `DelegateFunctionCallNode` auto delegate                 | Runtime name match        | `direct-static`            | Yes            | Shared matcher prefers an exact graph name, then the first contains match | No             | Counts only static-name `Tool` (`gptFunction`) nodes with an enabled connection path to the runtime-selected delegate input; dynamic Tool names are not provable |
| `CallGraphNode` + static immediate `GraphReferenceNode`  | Executor                  | `static-via-callgraph`     | Yes            | No                                                                        | No             | Only the immediate static `GraphReferenceNode` case is treated as statically provable                                                                            |
| `CallGraphNode` + any other input provenance             | Executor                  | `dynamic-via-callgraph`    | No             | Graph identity resolved at runtime                                        | No             | Includes dynamic `GraphReferenceNode`, generic object producers, code, and all nontrivial upstream chains                                                        |
| `GraphReferenceNode`                                     | Reference carrier         | none by itself             | N/A            | Can become dynamic when input-enabled                                     | No             | Merely producing a reference does not imply execution                                                                                                            |
| `ListGraphsNode`                                         | Reference carrier         | none by itself             | N/A            | Exposes all graphs for downstream runtime selection                       | No             | Only matters when feeding dynamic dispatch                                                                                                                       |
| `RunThreadNode` tool handlers                            | Executor                  | `direct-static`            | Yes            | Tool name chooses among a static set                                      | No             | Bundled OpenAI plugin surface                                                                                                                                    |
| `RunThreadNode` on-message hook                          | Executor                  | `direct-static`            | Yes            | No                                                                        | No             | Bundled OpenAI plugin surface                                                                                                                                    |
| Web-app `Button` / `Chat` action                         | Project entry point       | `direct-static`            | Yes            | No                                                                        | No             | Stored `action.graphId`; target and its supported dependencies are definitely reachable                                                                          |
| `ReferencedGraphAliasNode`                               | Executor                  | `cross-project`            | Yes            | No                                                                        | Yes            | Must not mark current-project graphs as used                                                                                                                     |
| `attachedData.evaluations.suites[].evaluators[].graphId` | Evaluation-only reference | excluded from reachability | Yes            | No                                                                        | No             | Validated by the Evaluation definition owner                                                              |

## `Call Graph` resolution

`Call Graph` is the main complexity multiplier.

The supported static allowlist is intentionally small:

- immediate upstream `GraphReferenceNode`
- connected from its `graph` output
- `useGraphIdOrNameInput === false`
- stored `graphId` still exists in the current project

Everything else is treated as dynamic.

That includes:

- input-enabled `GraphReferenceNode`
- nontrivial upstream chains
- code-generated graph reference objects
- `ListGraphsNode`
- generic object pipelines

Important nuance:

- `graph-reference` is coercible from `string` or `object`
- however, `CallGraphNode` currently looks up `context.project.graphs[graphRef.graphId]`
- a plain string input becomes `{ graphName, graphId: '' }` during coercion and therefore does **not** execute a graph by itself
- a compatible object or actual `graph-reference` value can still execute graphs without a `GraphReferenceNode`

So the stale assumption is not "strings definitely work", but rather "runtime-built graph-reference-like values can bypass `GraphReferenceNode` entirely".

## Supported Scope

Implemented analysis scope:

- built-in nodes
- bundled OpenAI `openaiRunThread` node

Explicitly unsupported:

- arbitrary third-party plugin nodes that may hide graph IDs in custom data shapes
- value-flow proof beyond the immediate static `GraphReferenceNode -> Call Graph` case

## Graph list indicators

`CronNode.process()` requires the stored `data.targetGraph` even when the editor
exposes `useTargetGraphInput`. Treat this as a static edge with a warning.

[`useGraphListPresentation.ts`](../packages/app/src/components/graphList/useGraphListPresentation.ts)
shows the broken-thread icon only for the `unreachable` bucket. Dynamic
dispatch alone cannot justify an unreachable warning.

That preserves the three-bucket model without collapsing dynamic `Call Graph` dispatch into a false negative. `Delegate Tool
Call` is handled from its connected Tool surface rather than by treating every graph name as callable: a manual delegate adds
only its stored handler/fallback IDs, while auto-delegate adds the exact first graph selected by the runtime for each connected
Tool node with a stored name. Selection prefers an exact graph-name match even if an earlier graph merely contains the Tool
name, then falls back to the first contains match. Both runtime and analysis call the same pure core matcher for that rule;
they only differ in the identity returned after matching (metadata ID for runtime, serialized project-map key for analysis).
Dynamic Tool names remain unproven and do not affect the indicator.

The graph list also uses the same dependency-edge collector in reverse for local context: when a graph is open,
every other graph with a supported same-project dependency edge to the open graph gets a small active-color dot beside
its name, and every web app with a Button or Chat action targeting it gets the same dot. This is source-reference visibility,
not reachability from Main, so it can mark direct static callers and Call Graph dynamic-dispatch callers even if those source
graphs are themselves unreachable. `Delegate Tool Call` nodes
are intentionally excluded from this reverse marker entirely, including manual handler and fallback edges, because
auto-delegate can theoretically route to any named graph and would make one delegate node appear to reference almost
every graph in the sidebar.

Both graph-list indicators are user-facing presentation preferences. The Settings modal's `Graphs` page can hide the
unreachable graph indicator feature and the reverse-reference dot feature independently, and both settings default to enabled.
When unreachable graph indicators are hidden, the sidebar also skips reachability analysis and does not show reachability
notices.
