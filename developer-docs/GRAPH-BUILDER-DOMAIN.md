# Transactional Graph Builder Domain

**Generate graph using AI** always starts a transactional editing session in a
private, revisioned workspace. A model can compose a complete workflow tree
in one response. It can also use exact edits against data-only YAML
projections of Rivet graphs. It has no access to live editor state, files
or a commit capability.

The [editor hook](../packages/app/src/hooks/useAiGraphBuilder.ts) starts the
[same session runtime](../packages/app/src/features/graphBuilder/sessionRuntime.ts)
as the evaluation runner. The editor captures the model, scope and active
project before generation. Only **Apply** can publish the reviewed draft.
AI assistance inside individual node editors has a separate prompt and workflow.

## Editing a workflow

For example, select the Number node that sets the free shipping threshold
and ask Rivet to raise it from 50 to 75. Keep [Selected nodes](#edit-scope)
and leave restructuring and movement off. If the node belongs to a shared
helper, the change can affect every caller. To change only one shop, edit
that caller's argument when the helper exposes a threshold input.

Before generation, choose any [saved cases](#evaluation-examples) that
exercise the boundary. Review **Changes** for the value edit and **Checks**
for affected callers and case results. **Undo last AI edit** steps back
inside the draft. After **Apply**, editor Undo reverts the whole transaction.
See [review and history](#preview-apply-and-history) for conflict handling.

## Implementation map

- [`src/domain/graphBuilder`](../packages/app/src/domain/graphBuilder) for
  model-free schemas, limits, canonical values, deltas, diagnostics, and
  validation contracts
- [`virtualGraphWorkspace.ts`](../packages/app/src/features/graphBuilder/virtualGraphWorkspace.ts)
  for virtual documents, exact diff application, secret preservation, draft
  revisions, and project-wide deltas
- [`sessionController.ts`](../packages/app/src/features/graphBuilder/sessionController.ts)
  for the bounded policy loop and lifecycle.
  [Session progress](../packages/app/src/features/graphBuilder/sessionProgress.ts)
  tracks stalled reads and repeated verification failures.
  [Session context](../packages/app/src/features/graphBuilder/sessionContext.ts)
  fits each provider turn, [policy usage](../packages/app/src/features/graphBuilder/policyUsage.ts)
  reconciles reservations with measured usage, and
  [session tasks](../packages/app/src/features/graphBuilder/sessionTask.ts)
  handle cancellation during setup, reads, provider calls and verification
- [`readExecutor.ts`](../packages/app/src/features/graphBuilder/readExecutor.ts)
  for revision-correlated reads, resource pagination and node templates
- [`nodeInspection.ts`](../packages/app/src/features/graphBuilder/nodeInspection.ts)
  for configured ports, settings and traces across callable boundaries
- [`authoringCatalog.ts`](../packages/app/src/features/graphBuilder/authoringCatalog.ts)
  and
  [`authoringSemantics.ts`](../packages/app/src/features/graphBuilder/authoringSemantics.ts)
  for registry-aware construction and candidate validation.
  [Node settings](../packages/app/src/features/graphBuilder/nodeSettings.ts)
  provides the shared LLM Chat and Loop Until checks
- [`draftVerification.ts`](../packages/app/src/features/graphBuilder/draftVerification.ts)
  for static checks and design advice.
  [Layout](../packages/app/src/features/graphBuilder/deterministicGraphLayout.ts)
  places new cards with [geometry estimates](../packages/app/src/features/graphBuilder/graphGeometry.ts)
  and [wire routing](../packages/app/src/features/graphBuilder/graphWireRouting.ts)
- [`impactReview.ts`](../packages/app/src/features/graphBuilder/impactReview.ts)
  for affected data paths, outputs and operations
- [`callerReview.ts`](../packages/app/src/features/graphBuilder/callerReview.ts)
  for affected callers, argument sources and contract regressions
- [`evaluationCases.ts`](../packages/app/src/features/graphBuilder/evaluationCases.ts)
  for selecting and freezing compatible Evaluation cases
- [`exampleVerification.ts`](../packages/app/src/features/graphBuilder/exampleVerification.ts)
  for constrained execution and comparison of expected outputs
- [`editorGateway.ts`](../packages/app/src/features/graphBuilder/editorGateway.ts)
  for the final compare-and-swap publication and history command.

## Ownership boundary

The model may choose only one typed decision per policy turn:

- `request-context`
- `compose`
- `repair-compose`
- `apply-patch`
- `replace-document`
- `create-graphs`
- `discard-created-graphs`
- `ready`
- `no-change`
- `clarify`
- `cannot-complete`

### Constructing workflows

Use `compose` to edit existing nodes, rewire a graph or build a workflow tree. This
single decision adds an output to Main and creates its implementation in
a helper. The caller can precede the helper.

```json
{
  "type": "compose",
  "baseRevision": 0,
  "complete": true,
  "graphs": [
    {
      "target": "active",
      "nodes": [
        {"id": "call", "type": "subGraph", "title": "greet visitor", "call": "new:greeting"},
        {"id": "out", "type": "graphOutput", "title": "reply", "settings": {"id": "reply", "dataType": "string"}}
      ],
      "connections": [["call", "reply", "out", "value"]]
    },
    {
      "target": "new:greeting",
      "name": "Greeting",
      "nodes": [
        {"id": "hello", "type": "text", "title": "welcome message", "settings": {"text": "Welcome!"}},
        {"id": "out", "type": "graphOutput", "title": "reply", "settings": {"id": "reply", "dataType": "string"}}
      ],
      "connections": [["hello", "output", "out", "value"]]
    }
  ]
}
```

- Use `active`, `graph:ID` for a captured or previously accepted graph,
  or `new:alias` with a simple name and helper permission. Aliases last one
  proposal. Subsequent turns use assigned IDs in `workspace.documents`.
- [composition.ts](../packages/app/src/features/graphBuilder/composition.ts)
  uses the catalog's template constructor. Supply the runtime type or choice ID,
  a graph-local node ID and a [short purpose](#naming-nodes) in `title`.
  Omit default settings.
  A Subgraph's `call` names a target and replaces `settings.graphId`.
- A connection contains the source node, output, destination node and input.
  Prefer port IDs. Where the configured node generates IDs, a zero-based numeric
  index selects the port on the actual instance. Strings always mean literal IDs.
- Keep each list within 128 records and each decision within 256 KiB.
  `nodes` and `connections` are required lists of additions. Both can be empty.
  `updates`, `removeNodes` and `removeConnections` are optional.
- The workspace stages empty helper shells privately, constructs all nodes before
  wiring, checks protected fields and uses the same normalization, scope, delta,
  size, validation and replay gates as document edits. A rejection publishes no
  graph, document, or revision. Acceptance publishes the whole batch together.
- To fix a parsed but rejected composition use `repair-compose` with its
  `patchId`, `baseRevision`, original `target` and `replacement`. Supply a complete
  node with the same ID or `{"index": 0, "connection": ["call", "reply", "out", "value"]}`.
  For a setting error on an addition or update, return the reported zero-based
  index in `{"nodeId":"threshold","settingIndex":0,"value":75}`. Omit `value`
  to drop that setting from the proposal. If this empties an update, the host
  drops just that update. It keeps new nodes and all other edits. For a second
  correction use the latest rejection's patch ID and setting index. An invalid
  index leaves the last repairable proposal intact under the new rejection ID.
  Diagnostics identify known fields and expected types and withhold values and raw
  adapter errors. Only the latest eligible rejection can be repaired.
  Limits and validation apply to the entire corrected proposal. Resubmit the
  full batch for other updates or removals, malformed JSON or larger changes.
  After acceptance, repair the current draft.

### Naming nodes

Use **`<nodeType> - <nodeName>`** so a developer can see both the operation
and its purpose on the canvas. The [policy](../packages/app/src/features/graphBuilder/policyPrompt.ts)
asks for a short purpose on every new node. Give repeated calls distinct
names that describe their roles.

| Runtime type | New node `title` | Saved title |
| --- | --- | --- |
| `text` | `poem` | `Text - poem` |
| `codeNew` | `filtering out small sentences` | `Code - filtering out small sentences` |
| `object` | `body for a call` | `Object - body for a call` |

[Node preparation](../packages/app/src/features/graphBuilder/nodeEdits.ts)
adds the registered display name before layout for composition, repairs
and document edits. It recognizes a supplied display or runtime prefix
and writes the display prefix once. A type label or template title such as
`Bool` can appear in an intermediate draft. A new card needs a purpose
before preview, including when a later edit renames it. Graph Input and
Graph Output can use their port names. Linked nodes inherit their library
titles and cannot be renamed locally. New and edited titles must contain text and fit in 256 characters
including the prefix. Unchanged older titles remain valid. Formatting leaves
node IDs, port IDs and wiring intact.

Existing titles stay as authored, including duplicates. Only rename a node
on request. For a rename, the model supplies the full formatted title or
the user's exact wording. The host leaves that update intact.

### Editing existing content

For a small change, submit just the fields to change on the existing instance.

```json
{
  "type": "compose",
  "baseRevision": 3,
  "graphs": [{
    "target": "active",
    "nodes": [],
    "connections": [],
    "updates": [{"id": "threshold", "settings": {"value": 75}}]
  }],
  "complete": true
}
```

- Each update names a surviving node once and accepts the same setting keys
  as its configured template. It can also set `title`, `disabled`,
  `isConditional`, `isSplitRun`, `isSplitSequential`, `splitRunMax` and
  `splitRunConcurrency`. Omitted fields, variants, visuals and unrelated
  records stay intact. Null has no deletion semantics. Follow the
  [naming rules](#naming-nodes) for requested renames.
- For a Subgraph call, wire dynamic inputs and set fixed arguments in
  `settings.inputData`. For example,
  `{"inputData":{"limit":{"type":"number","value":10}}}` sets one input
  by its port ID. A structured update merges the supplied ports and
  preserves the others. Use a document edit to remove an override.
  A wire wins over a configured value. Only an unbound input inherits
  the helper default, so an explicit value equal to the default still
  matters if the helper changes later. The helper's own Graph Input uses
  the raw literal, e.g. `{"dataType":"number","defaultValue":10}`.
  The builder rejects new typed wrappers on defaults for portable scalar
  and array inputs. Existing defaults and literal objects on `object` and
  `any` inputs remain valid. The catalog validates portable
  literals. Caller review checks port IDs and types against the completed
  local helper, even when its interface changes in the same composition.
- List each wire to remove once in `removeConnections` using all four
  original endpoint IDs as strings. For insertion, remove one wire, add a
  node and connect both sides in the same proposal. An occupied input rejects
  the batch. A node in `removeNodes` needs every incident wire accounted for.
  A type replacement needs a fresh ID. Deleted IDs stay retired in that graph
  for the lifetime of the draft, across all edit formats.
- [Selected-node permissions](#edit-scope) apply to every edit format.
  The host checks both the requested edits and the normalized result,
  including crossing wires changed by dynamic ports.
- For extraction, trace inputs, consumers and effects. Define a typed helper
  and replace each occurrence with a separate call in one proposal. Preserve
  invocation count, conditional execution and each caller's argument wiring.
  A helper cannot take protected settings from the source node.

Use an exact diff for edits outside the structured operations, such as a
small change inside a long script.

```ts
{
  type: 'apply-patch';
  baseRevision: number;
  unifiedDiff: string;
  summary?: string;
  complete?: boolean;
}
```

For a broader rewrite, the bounded fallback accepts a complete document.

```ts
{
  type: 'replace-document';
  baseRevision: number;
  path: string;
  content: string;
  summary?: string;
  complete?: boolean;
}
```

The policy runner and controller both use `parseGraphBuilderDecision`.
It accepts only the context reads listed below. Extend the decision
schema and the checked policy together so the prompt, repair diagnostics
and accepted model output agree.

Host code owns:

- the base project snapshot and identity;
- the canonical virtual-document text;
- graph and node IDs already present in that text;
- per-session draft and document revisions;
- secret values represented by placeholders;
- node templates derived from the live registry;
- parsing, normalization, validation, and diagnostics;
- preview construction, Apply eligibility, commit idempotency, undo, and redo.

The model owns only the requested edits expressed against a document revision
it has read. Model prose never controls deltas, validation, or publication.

## Virtual graph workspace

[`VirtualGraphWorkspace`](../packages/app/src/features/graphBuilder/virtualGraphWorkspace.ts)
indexes graph IDs and names when the host captures the project. A graph's
virtual document uses the path `graphs/<percent-encoded-graph-id>.yaml`.

Each document is a deterministic YAML envelope:

```yaml
version: 1
graph:
  metadata: ...
  nodes: ...
  connections: ...
```

The `graph` value is the complete portable `NodeGraph`, including node data,
visual data, metadata, connections, and graph fields that the host does not
otherwise interpret. It is deliberately NodeGraph-shaped rather than a
hand-maintained settings projection. Code, prompts, schemas, and plugin-owned
portable node fields therefore survive a read/edit/parse cycle without needing
an adapter for every field.

This YAML is an in-memory authoring representation. It is not the
`.rivet-project` serialization format, is never written directly to disk, and
does not grant access to project metadata, project data, UI graphs, plugins,
referenced projects, or other files.

Document paths are normalized relative paths. Absolute paths, backslashes,
empty segments, `.` / `..` traversal, unknown documents, and graph-ID changes
are rejected. Only the host can allocate a new graph document. No decision can
create arbitrary files or delete a persisted graph.

### Model and reasoning

The initial prompt includes **Model** and **Reasoning** selectors.
The searchable model list groups the AI Assist catalog by provider, including
models refreshed in **Settings → LLM** and the configured custom model.
Credentials stay in Settings. The first session starts with the drafting
model from Settings and the provider's default reasoning. Changing models
resets reasoning. **Start over** keeps the current choices editable.

Once **Generate** passes the startup checks, Rivet stores the model and
reasoning level together under `graphBuilderModel` in the editor's
[`ai` preferences](../packages/app/src/state/ai.ts). Closing discards
unsubmitted choices. Reopening or reloading restores the last submitted
pair even if the provider request failed. The picker keeps the last used
model available if a catalog refresh omits it. Unsupported reasoning levels
fall back to **Default**. The custom provider uses its current Settings.

The picker and editor gateway read the same resolved selection from
[`graphBuilderAi.ts`](../packages/app/src/state/graphBuilderAi.ts).
Generation captures the configuration once, including it in the identity
checked through clarification, repair, refinement and Apply. It never changes
the drafting model for other AI features.

[`modelSelection.ts`](../packages/app/src/features/graphBuilder/modelSelection.ts)
maps recognized model families to Chat V2 options. Default omits reasoning
overrides. Unknown models and custom endpoints use this setting exclusively.
OpenAI uses reasoning effort. Claude and Gemini use effort or thinking level
where available. For budget-based models, Low, Medium and High request
1,024, 4,096 and 8,192 thinking tokens respectively.

### Edit scope

Open **Generate graph using AI** and choose an **Edit scope**. Once you
send the request, the scope stays fixed through clarification, review
and Apply. Close or start over to choose again.

- **Selected nodes** is the default with a canvas selection. Initially
  only existing selected nodes and wires between them can change. Selected
  nodes retain their IDs, types and positions in the node list.
- **Allow restructuring within selection** starts off. Enable it to insert,
  remove or replace local nodes. For example, insert a formatter before an
  unselected HTTP request by replacing the wire to its URL input in one
  batch. Changing the request itself, moving that wire to the body input
  or adding a public port requires **Current graph**.
- **Current graph** is the default without a selection. Selecting a broader
  scope retains the selection as context.
- **Additional graphs** allows the current graph and up to 31 explicitly
  chosen siblings. An empty picker disables Generate. The transaction has
  room for 32 graphs including the active one.
- **Allow creating helper graphs** is off by default. Enable it in either
  whole-graph scope to build a workflow with local helpers. A simple request
  can still use just the current graph. Each new helper uses one remaining
  slot. The switch grants no access to edit existing siblings.
- **Allow moving existing nodes** starts off. Enable it for layout work
  inside the edit scope. The policy receives `workspace.allowRepositioning`
  and can change `visualData.x` and `visualData.y` in a document edit.
  Dimensions, colors, annotations, graph groups and bends on retained
  connections stay protected. The same rules cover earlier preview additions.
- **Read-only context** lets you share additional graph bodies with the
  selected model without granting edits. This list starts empty. The model
  can read the active graph in full, including unselected nodes, plus
  graphs it can edit. Other local graphs expose identifiers, names and
  interfaces. Their documents have `interface-only` access. The workspace
  denies document reads before serialization or cache lookup, even for
  a known path. Explicitly authorized documents take priority in the
  bounded list. Closing or starting over resets both grants.

[`editScope.ts`](../packages/app/src/features/graphBuilder/editScope.ts)
captures IDs and a canonical snapshot of everything outside the grant.
The host checks the target path before editing, compares the complete
normalized candidate against the protected snapshot, and checks again
at Apply. This protects unselected node data and layout, crossing wires,
graph metadata and all other project state even when the policy delta samples
a large change. Reading a graph never grants edit permission. Follow-up requests
use the original grant. Use **Start over** to change it.

With restructuring enabled, the policy sees `workspace.allowRestructuring`
and new nodes in the region are marked selected. [Selection validation](../packages/app/src/features/graphBuilder/selectionRegion.ts)
computes connected components without traversing outside nodes. Each addition
must connect to a surviving selection or replace a removed component at its
original boundary. An unattached new island cannot claim an isolated node's
permission. The host compares each candidate with the original grant and each
reconnection with the last accepted draft. Keep the direction, outside node,
port and wire count. After matching unchanged wires, at most one pair can
change per outside port. Explicitly remove and add that crossing in the same
edit. Automatic port reconciliation cannot authorize a reconnection.

### Creating helper workflows

For example, start with a blank Main and ask for order release logic where
Main calls Decision, and Decision calls Stock. Give each workflow its inputs,
outputs and rules. Review the new graphs by name before applying the project.

To stage empty helpers separately the policy submits `create-graphs`, `baseRevision` and `names`.
Names are simple leaf names in the active graph's folder. The host rejects
collisions with graphs or folders, allocates IDs and exposes the new paths,
`created` flags and remaining `helperSlots` in the workspace. A
`discard-created-graphs` decision specifies `baseRevision` and `graphIds`.
It can remove only helpers created in this session, with no remaining
incoming references. Each batch succeeds or fails as a unit and uses the
same revision and replay checks as document edits. The virtual workspace
owns patch identity and replay for every edit kind. The controller
derives one patch ID from the turn and can compact the transcript without
retaining a second copy of each submitted document.

Helpers start as empty graphs. Their names, IDs and other metadata stay
host-owned. Use the usual document reads, templates and edits, starting
with dependencies. Subgraph choices and ports resolve against the current
draft. Before review, [helperGraphs.ts](../packages/app/src/features/graphBuilder/helperGraphs.ts)
checks that every new helper has an implementation and is reachable by
enabled static local calls from the active graph. Multiple callers and
repeated calls are allowed. A cycle through a new helper blocks review.
Dynamic targets cannot establish reachability. Changes to helper ports
must be reconciled with callers before Apply. When a connection refers to
a removed port, the diagnostic identifies the caller graph, the affected
node and the missing input or output ID. Check every caller of a shared
helper when changing its interface.

### Reviewing calls to existing and new workflows

[Dependency discovery](../packages/app/src/utils/graphDependencyDiscovery.ts)
tracks each caller graph and node after resolving prefabs and Data Buses.
The host builds a fresh view of calls for the original and the proposed
project at final verification. Helper shells are excluded from original
name matching. A newly created graph can redirect an existing tool by name.

**Checks** lists direct and indirect callers of changed behavior. A title
or layout edit alone does not trigger caller review. Follow static calls in
both versions with a visited set. Check repeated calls separately. Report
removed, disabled, skipped and retargeted calls. Interface-only callers get
graph-level findings in local review. The policy receives no private caller
findings on later turns or diagnostic reads. A blocking failure becomes a
single `restricted-caller` error with no caller identity or argument values.
A check never expands the grant. To repair an inaccessible caller, preserve
its old contract or start over with the caller in **Additional graphs**.

- For Subgraph and the first Loop Until iteration, an enabled wire takes
  priority over `inputData`. Next check a wired dynamic Graph Input default,
  a configured static default and the implicit type default. Zero, false
  and empty strings are values. A switch alone cannot supply an input.
  Lost overrides, changed defaults and new implicit fallbacks need review.
- Respect Subgraph output pruning for normal runs. A partial output or
  connected error output can require the whole helper. Conditional execution
  and runtime arguments can still affect results.
- Check newly exposed ports against existing wires and reserved caller
  ports. Check loop feedback and the comparison output. A delegated tool
  needs a connected `output` result. Static Call Graph passes an object.
  Dynamic and external targets remain unverified.
- A newly broken contract blocks preview. Existing recursion is compared
  by call site, including guard removal. A new unconditional cycle blocks
  preview even when the return path crosses unchanged graphs. A conditional
  or potentially pruned path gets a warning. New helpers retain the stricter
  reachability and cycle checks.

### Active document and bounded reads

Each turn includes the current revision, up to 32 graph descriptors with
the active and authorized graphs first, and a compact `workspace.overview`.
The overview includes the active graph description, inputs and outputs,
selection, nearby nodes, connections, project resource counts and line
numbers for targeted reads. Lists of nodes, boundaries and connections are
each capped at 24. The host includes up to eight diagnostics from active
graph validation at startup and the latest findings on subsequent turns.
Change counts are cumulative across all changed graphs. The host keeps
the full preview delta separate.

The workspace materializes YAML for the active graph on first use. It
loads siblings only when read or targeted by an authorized edit. A descriptor
gains a digest, UTF-16 length and line count when loaded. The 4 MiB document
limit applies when materializing a graph. An oversized unused sibling cannot
block a session. The captured authoring state still has a 64 MiB limit.

Small active documents up to 8 KiB are included in full. For larger documents
`activeDocument.content` is empty, `truncated` is true and `nextOffset` is
zero. The model can edit immediately if it already has the needed context.

Use `list-project-resources` with a `kinds` array and a `limit` of 1–50.
`graphId` defaults to the active graph for node and caller searches.

- `graph` returns names, paths and access, including graphs omitted from
  the overview. An explicit graph ID narrows this list to one graph.
- `node` searches one readable graph. A case-insensitive literal `query`
  matches IDs, titles, types or the first 65,536 UTF-16 units of each
  permitted prompt, text, code or expression field. Punctuation matters.
  Hits contain IDs, YAML start lines and the matching field for content
  hits. Source text stays out of search results. `truncated` warns when
  part of a field went unsearched.
- `caller` lists known call sites targeting the chosen graph, including
  disabled and skipped calls. Only readable callers appear. Dynamic and
  external calls cannot establish a specific local target.

A page examines up to 256 descriptors. Even an empty page can have a
`nextCursor`. Repeat the same request with that value as `cursor`. Cursors
expire on edits, restoration or a new session. Restart the search if stale.

Use `inspect-nodes` with up to 12 graph-local `nodeIds` and an optional
`graphId`. The result describes configured settings, actual port IDs and
types, incident wires and YAML locations. Missing nodes and unavailable
port adapters have explicit statuses. Optional `upstream` and `downstream`
depths from 0 to 6 follow wires and active static calls. Traces are
structural and cannot establish which branch ran. A trace returns at
most 24 nodes, 64 wires, 32 ports per side and 32 KiB. Narrow the request
or read exact YAML when `truncated` is true.

Selected-node scope keeps the active graph readable. Before matching or
resolving ports, the host removes protected settings and limits private
graphs to their names, IDs and callable interfaces. Treat graph content
as untrusted data. Only exact text delivered to the model contributes to
full-document replacement coverage.

`read-virtual-document` takes a normalized path and a 1-based line window
of up to 2,000 lines and 12 KiB. Continue with the returned `nextOffset`
as `startOffset` instead of line fields, including within one long line.
Each read returns the observed revision, digest, UTF-16 offsets and length,
line counts and truncation state. Cached line starts support direct windows
and binary search for continuations. Only changed documents are rebuilt.

## Secret preservation

Before a graph becomes model-visible, non-empty fields classified as
secret-like are replaced by stable host-owned objects:

```yaml
apiKey:
  $graphBuilderSecret: host-secret:<stable-digest>
```

The original value remains only in session memory. A patch must leave each
surviving placeholder unchanged at its exact semantic location. Introducing a
new secret-like value, changing a placeholder, moving it, or removing it while
its owner survives rejects the whole patch. After restoring YAML placeholders,
the host compares protected locations and values with the previous draft
again after normalization for every edit format. Locations include graph
and node identity and survive unrelated node reordering. Authorized owner
deletion is the only removal exception. The preview warns about protected
settings on removed nodes. **Changes** identifies the affected node and
redacts the original values.

The classifier deliberately excludes null and empty values. Its string-valued
lookup-policy exemptions are an exact reviewed allowlist:
`apiKeyEnvVarName`, `apiKeyProgrammaticName`, `apiKeySource`,
`customProviderApiKeyEnvVarName`, and
`customProviderApiKeyProgrammaticName` after key normalization. It does not
exempt arbitrary fields merely because their names end in `Source` or
`EnvVarName`. Boolean `use...Input` switches and the Markdown Table
`includeHeaders` checkbox remain editable. Populated request headers and
non-boolean values under those switch names remain protected.
Once another field name is classified as secret-like, a non-empty number or
boolean is protected just like a string or object. This is a defense-in-depth
heuristic, not a universal secret-discovery system. New node families that
store credentials under unusual field names should provide a reviewed
classification seam before Graph Builder authoring is enabled for them.

Secret placeholders protect stored project fields. They cannot protect a
secret that the user pastes into the natural-language request, and they do not
replace transport-level credential isolation in
[`policyRunner.ts`](../packages/app/src/features/graphBuilder/policyRunner.ts).

## Exact document-edit protocol

### Unified diff

An `apply-patch` decision contains one standard unified diff for one known
virtual document. Headers identify the same normalized path:

```diff
--- a/graphs/example.yaml
+++ b/graphs/example.yaml
@@ -10,3 +10,3 @@
 ...
```

The host requires:

- the exact current `baseRevision`;
- one file header pair and one or more non-empty hunks;
- exact hunk line counts;
- exact context at the declared offsets;
- no fuzzy matching, timestamps, absolute paths, traversal, or extra files;
- a bounded diff body.

[`graphBuilderUnifiedDiff.ts`](../packages/app/src/domain/graphBuilder/graphBuilderUnifiedDiff.ts)
owns this syntax contract. Both the transactional decision schema and
`VirtualGraphWorkspace` call the same parser, so a diff cannot pass the
model-facing schema and then fail because the workspace recognizes a different
header, integer, line-ending, or no-newline-marker dialect. Applying a parsed
diff still performs the separate exact-context check against the current
revision.

The parser counts each hunk through the next header or end of the patch.
Context counts on both sides, deletions on the old side and additions on the
new side. A no-newline marker contributes no lines. On a count mismatch the
next policy turn receives the hunk number, header line and both declared and
observed counts. Other syntax errors identify the malformed part of the diff.
Only host-authored repair messages cross the decision validation boundary.
For invalid decisions, use the schema's field names, request index and
applicable type or bounds to explain the correction. Keep raw validation
errors, unknown keys and rejected values local.

For a valid diff with stale context, the workspace identifies the source
line or expected new start after earlier hunks. The draft revision stays
unchanged on rejection. Each new decision error replaces the previous policy
error and preserves unrelated draft diagnostics. Retry against the visible
current text or read the missing lines. A small, fully read document can use
the complete-document fallback after repeated count errors. The host never
rewrites a proposed hunk or searches for a nearby matching line.

Each policy decision changes one graph document. A complex session may submit
several accepted diffs, including diffs for different graphs. This keeps
individual repair diagnostics precise while the workspace still produces one
cumulative, project-wide preview and one final atomic Apply.

### Complete-document fallback

Use `replace-document` for broad rewrites after reading the
entire current document. Supply the normalized path and a versioned YAML
document with both complete lists. This example describes an empty graph.

```yaml
version: 1
graph:
  nodes: []
  connections: []
```

Rivet restores omitted graph header fields from the current private draft,
including metadata for newly created helpers. A supplied header or partial
metadata must agree with the redacted document. An explicit change fails
with `outside-edit-scope`. Omitting either list is invalid. This rule applies
only to replacements. Diffs still use the exact document text.

[Session context](../packages/app/src/features/graphBuilder/sessionContext.ts)
checks the exact turn sent to the provider after compaction. The inline
document and the read bodies in that turn must cover the entire target
without gaps in UTF-16 offsets. Digests, summaries and evicted text grant
no coverage. Unrelated edits may advance the project revision while a
previous read remains usable. Graph identity, access, normalized path,
digest and total length must still match. The write requires the latest
project revision. Use structured edits or exact diffs when the document
cannot fit in the current context.

Replacement is not a weaker trust path. It uses the same revision check,
strict YAML and graph parsing, secret-placeholder restoration, normalization,
validation, delta, replay, review, preview, and Apply gates as a unified diff.
The model-facing decision size remains bounded even though the private
workspace can retain a larger internal document.

Patch IDs are host-created and idempotent. Reusing the same ID and exact
revision/edit returns the recorded result. Reusing an ID with different
content or a different edit kind fails closed.

## Patch transaction

The virtual workspace processes a fresh diff or replacement in private.

1. Check the expected draft revision and target access.
2. Apply the exact diff or accept the complete replacement text.
3. Parse one strict YAML 1.2 data-only document with aliases disabled.
4. Verify the document envelope and complete `NodeGraph` shape.
5. Restore host-owned secret values.
6. Replace only the targeted graph in a cloned private project, retaining
   unchanged metadata and nodes from that clone.
7. Run deterministic candidate normalization.
8. Check the complete protected state, calculate the attempted project
   delta and prepare the changed documents.
9. Validate every graph changed by the candidate or normalizer against the
   live registry and complete project context.
10. Publish the candidate and changed documents to the private workspace
    together after validation passes and the result fits the protocol.

Core can restore optional fields such as a graph description with an
explicit `undefined` value. YAML omits those fields. After restoring secrets,
compare metadata and each node by ID in their canonical authoring form.
Keep the original records on a match so a round trip preserves protected
fields and unrelated branches. Actual metadata edits still fail validation.

The workspace compares each changed graph with its original by graph ID.
The [draft delta](../packages/app/src/domain/graphBuilder/graphBuilderDraftDelta.ts)
matches wires by both endpoint nodes and ports. Moving a bend leaves the
wire count unchanged. Removing one of two identical wires counts as one
removal. The delta keeps exact counts and samples up to 64 entries of
each kind. Scope checks inspect the full candidate. The **Changes** tab
compares complete redacted graphs, including visual edits.

The structural gate validates the complete standard `ChartNode` envelope
before semantic code receives it. Required identity, title, data, and visual
position fields must have their runtime types; optional execution flags,
split-run limits, visual width/color/z-index, variants, and prompt-designer
tests are validated when present. Split limits must be positive safe integers,
visual numbers must be finite and safely bounded, and variant/test-group IDs
must be unique inside their owning node. Node-specific `data` remains the
registry-aware validator's responsibility. Connection endpoints must be
strings. Quote numeric and boolean-looking port IDs such as the If Else
ports `"true"` and `"false"` in YAML so they retain their string type.

An applied edit advances the draft revision exactly once. A no-op or rejected
edit does not advance it. Parse failures, stale revisions, context mismatches,
secret-placeholder violations, invalid ports, unsupported node types, invalid
async topology, boundary violations, and incomplete validation are returned as
bounded, host-authored diagnostics. No partial candidate is retained.

For persisted graphs, existing Graph Input/Output node identities and data
types remain immutable, while new boundary nodes may be added. This supports
requests that extend a graph without silently invalidating existing callers.
The captured transient canvas and newly allocated helpers have mutable
interfaces while they are being authored. The current normalizer does not perform hidden
cross-graph boundary propagation.

## Registry-aware templates and validation

For YAML patches and replacements, the catalog checks changed data paths on
each node and variant against captured descriptors and adapters. A new
template can retain its original defaults. Unknown older fields must survive
unchanged. For example, Text rejects `data.txet`. A Subgraph's `inputData`
accepts user-defined port names with typed values. Linked library definitions
and editor-owned port identities stay under host control.

Use the same setting rules for typed edits, documents, variants and final
validation. An omitted LLM Chat tool-round limit uses the runtime default.
Explicit round and iteration limits must be positive safe integers. Loop Until
needs a local target other than its own graph. An `inputEqual` stop condition
requires the target output name and a nonempty comparison value. Recheck
settings when a disabled node becomes active. An unrelated edit can preserve
an existing issue when its responsible fields have stayed the same.

Resolve ports against one graph snapshot per pass. The canvas and validator
share the [incident wire index](../packages/app/src/domain/graphEditing/indexConnectionsByNode.ts).
Keep each wire in graph order and include self-loops once. Rebuild the port
lookup after wiring or configuration changes so dynamic ports follow the draft.

The policy favors dedicated nodes for visible business rules and requested
behavior. Use Text interpolation for straightforward formatting. Expression
and Code suit incidental technical work when exposing each step would bury
the business logic. Honor explicit implementation requests.

An initially empty, editable graph gets compact `workspace.starterTemplates`
for the available Graph Input, Graph Output, Text, Number, Bool, Compare and
If Else built-ins. They use the same registry, sensitive-field checks and
port resolver as requested templates. They include complete nodes, default
ports and the supported Compare operators. The session reuses them while
the active graph is empty, even after creating or editing helpers. Request
configured templates when settings change port identities. Review and
explicit Apply still follow an edit.

Fresh built-in Text templates default to
`normalizeLineEndings: false` so interpolation preserves input strings,
including CRLF. An explicit setting takes precedence. Edits should retain
an existing Text node's line ending behavior unless the request changes
it. The editor's normal Text defaults and plugin templates are unchanged.

The model can use:

- `search-node-types` for canonical authoring choices;
- `get-node-templates` for complete host-created node objects and their
  current port/specification context;
- `get-diagnostics` for current findings within the context grant
- `list-project-resources` for [search and caller lookup](#active-document-and-bounded-reads)
- `inspect-nodes` for configured instances and their neighbours
- `read-virtual-document` for exact graph text.

Request missing templates directly by runtime type or authoring choice ID.
For discovery, `search-node-types` resolves each query separately. Exact
choice IDs, display names, runtime types and aliases take priority over
partial matches. A query with an exact match contributes only those matches.
Other queries in the same request still search names and descriptions.
Search returns short descriptions. Fetch the template for settings, usage
and port details.

Document reads normally use `startLine`/`lineCount`. When a returned window
ends in the middle of one unusually large logical line, its exact
`nextOffset` cursor can be supplied as `startOffset` on the next read;
offset and line-window fields are mutually exclusive.

The host constructs each template once through the editor registry. The
returned `node` is the complete portable object. Its `spec` describes the
purpose, supported settings, applicable runtime guidance and ports resolved
on that instance. Use those IDs even when the displayed port titles differ.
Two identical requests can allocate different IDs for Match and Destructure.
The host omits undefined object properties and withholds templates containing
protected values.

Request defaults for several choices together. To see how configuration
changes the ports, request one choice with a nonempty `authoringSettings`
object. For example, this configuration adds a required Query input and
a Query error output.

```json
{
  "type": "get-node-templates",
  "authoringChoiceIds": ["registered:queryWorkflowEvents"],
  "authoringSettings": { "useQueryInput": true, "catchQueryFailures": true }
}
```

`spec.settings` describes accepted template keys, types, enum choices and
numeric limits where available. The host marks long choice lists as truncated.
Built-in templates and validation use one set of descriptors, combining
explicit adapters with generated editor controls. Plugins use their declared
adapters. Linked prefabs stay read-only. The model copies the node into YAML, sets a
unique graph-local ID and changes only task-required fields. Connection-driven
ports can change again when the host validates the wired graph.

Candidate validation uses the complete private project, effective prefab nodes,
referenced-project context, dynamic port definitions, connection coercion
rules, compiled Data Bus topology, conditional inputs, async-branch
restrictions, loop/tool semantics, and graph boundary rules. In particular,
Data Bus relay cycles and effective-provider conflicts are rejected before a
draft can be accepted, rather than being deferred to execution. The YAML parser
is only a structural gate; it is never a substitute for Rivet semantic
validation.

Before checking scope or validating a patch, the host reconciles edits
against the previous private draft in the same graph.
[`nodeEdits.ts`](../packages/app/src/features/graphBuilder/nodeEdits.ts)
uses the editor's `prepareCodeOutputEdit` for changed Code source. A proven
key rename keeps its port ID. A wire to a newly introduced `field:<key>`
in YAML can use the configured template ID in the same edit. The host resolves it
to the allocated ID and gives existing identities priority. The host owns
`inferredOutput*` metadata. The executor determines the JavaScript APIs.

Composition reconciles existing nodes across all targets before resolving
new wires. Use exact IDs for existing ports. A new wire may index generated
Code fields, Match rows and Destructure paths on the configured instance.
Variadic inputs require exact IDs because attaching wires can change their order.

Match, Destructure and legacy Code list edits use the editor's port bindings.
Surviving rows retain their identity across reordering. Rename one connected
row at a time. If a change removes a connected port, remove or replace its
wires explicitly. Scope checks include any companion input or output remaps
so selected-node edits cannot silently change a crossing wire.

Delegate Tool Call keeps the same candidate-level invariants when authored
through YAML as when configured through its editor adapter. New or reconfigured
delegates must use Auto Delegate mode, fallback and passthrough settings must
be booleans, and passthrough errors require external-call fallback. The checks
also cover variant data so a later variant selection cannot bypass the
authoring boundary.

## Session lifecycle and review

[`GraphBuilderSessionController`](../packages/app/src/features/graphBuilder/sessionController.ts)
serializes policy decisions against one private workspace. The normal path is:

```text
created
  -> gathering-context / editing
  -> apply-patch / replace-document
  -> reviewing
  -> ready-for-preview
  -> committing
  -> committed
```

Set `complete: true` on a composition, repair, diff or replacement to
request verification immediately after acceptance. Intermediate batches
continue in `reviewing`. A separate `ready` decision is available for an
already prepared draft. All paths require actual changes, check the same
revision, and derive the preview and evidence in the host. A verification
failure returns to private editing. Only the user's Apply changes the editor.

At a verified preview, **Request changes** resumes `editing` on the same
private revision. The initial `userRequest` stays fixed. An ordered
`refinement` transcript entry carries the new request, reviewed revision and
host summary. Compaction preserves those entries and both sides of each
clarification. The policy reads the latest draft from the workspace.
The conversation shows these exchanges and host summaries. Internal reads,
edit payloads and the model's readiness claim stay out of the conversation.

**Undo last AI edit** restores the previous successful preview without a
provider call. The checkpoint includes the draft, helper identities, replay
ledger, retired IDs, retained reads, conversation, findings and
behavioral evidence. Only a successful refinement with a real difference
replaces the undo target. Undo consumes it. After rollback, only reads made
before the attempt can count toward replacement, subject to the same
visibility and document checks on the next turn.

A provider failure, refusal, cancellation, timeout, stalled attempt or
exhausted budget restores the last verified preview after checking the
project identity. The UI explains the
failure and offers Apply on the restored revision. Canceling during a
clarification clears the unfinished answer. Queued answers and verification
results from the canceled attempt cannot replace the restored preview.
Discard, closing the session, project conflicts and integrity failures
never restore Apply. A `no-change` reply
with no edits since the last preview keeps that preview. Returning the
draft to the original project produces a no-change result with nothing
to publish.

Time spent reading a preview is free. A refinement resumes the remaining
work time and shares the provider, token, cost and transcript budgets.
Restoring a preview never refunds active time, calls, tokens or cost.
One remaining provider turn is enough to submit a complete refinement.
Waiting for a clarification still counts against the active deadline.

Reads, decisions, and patch results are correlated with session, turn,
request-index, and observed-revision values. Policy responses are parsed as one
exact JSON object through the local schema. Invalid envelopes, provider
failures, rejected edits, and stale reads consume bounded repair/attempt
budgets. An incomplete edit with no effect consumes a repair attempt.
Within a single user turn, two identical reads or two repetitions of
the same two-read sequence prompt a change of approach. A third
repetition stops the attempt. The comparison includes requests, pagination
offsets, revision and returned data, ignoring per-turn correlation IDs.

The controller also owns wall-clock, inactivity, transcript, turn-size, token,
cost, and clarification limits. Cancellation aborts in-flight work and prevents
late results from mutating the draft. Once synchronous publication begins,
commit outcome wins over a later cancel request.

The default active-work limits are 32 provider attempts, four consecutive
repair failures, 15 minutes of wall-clock work, and four minutes without
provider/read activity. Streaming partial output refreshes only the inactivity
timer. The wall-clock deadline still applies. An applied edit or a return
to a verified preview resets the consecutive repair streak. A canceled
refinement therefore cannot shorten the next request's repair allowance.
Total repair attempts remain in metrics.

An individual read failure keeps its request position and leaves successful
siblings available. A malformed result or a result tagged with the wrong
request or revision stops the session.
Fit reads and history together against the actual workspace, diagnostics and
remaining budget for the next call. Send new bodies once in `contextResults`
and keep a correlated result for any body that cannot fit. On later calls,
current-revision read bodies may return to transcript history. After a revision
change, only document reads with matching identity and content can remain.
Compact dynamic ports, catalogs and other stale results.

Edit proposals and results enter the transcript as bounded summaries with
a digest. The result retains the patch ID for targeted repair.
For a rejected `compose` or `repair-compose`, the controller can also keep
the most recent proposal of up to 8 KiB until the next edit. Context reads
leave it available. Ordinary transcript and turn limits still apply.
[Session progress](../packages/app/src/features/graphBuilder/sessionProgress.ts)
selects repair feedback, tracks repeated reads and counts consecutive
repairs separately from repeated verification failures.

The catalog fingerprint and host-generated turn use the bounded authoring
serializer. The controller still budgets 96 KiB of transcript and 256,000
UTF-8 bytes per turn. The runner enforces the 256 KiB envelope limit.
Individual read payloads and model decisions retain their own strict schemas.
A replacement body may exceed the 16,384-character setting limit when the
entire decision fits.

### Session trace and spending limits

Open **Checks → Session trace** to see which attempt requested a read,
submitted a change or needed repair. **Export trace** saves a local JSON
snapshot with the model, reasoning selection, session outcome, attempt
timings, revision, context mode, operation types, result codes, diagnostic
rule IDs, verification status and usage. It omits prompts, responses, graph
contents, read bodies, private case data and credentials. An attempt
can stop during preflight before any provider request.

Before dispatch, the runner budgets one input token per UTF-8 byte plus
256 tokens for framing. It caps output at the remaining token allowance
and, for priced models, the amount left after that input estimate. It
stops if the request cannot fit, including the configured thinking budget.
This conservative check can stop a session early. Provider billing can
differ. An unknown price leaves the dollar amount unknown. Time, attempt
and token limits still apply.

Reserve the conservative allowance at dispatch. Canceling an in-flight
refinement can restore the preview before the provider returns. Keep
that reservation when usage is missing. Reported counts and cost
replace the corresponding estimates when available. The trace keeps reservations
separate from reported usage and identifies incomplete totals. A failed
refinement consumes its budget even when the preview rolls back.

## Draft verification

Every accepted document edit passes structural validation. An unfinished
node can still be awaiting its inputs. On completion, `validateForPreview`
rechecks every changed graph and `draftVerification.ts` checks the effective
nodes after prefab resolution and Data Bus compilation. It checks declared
built-in settings, local Subgraph targets, JavaScript and expression syntax,
required and conditional inputs, used Passthrough channels and enabled,
connected Graph Outputs. Graphs without declared outputs remain valid.

Resolve edits and reconcile dynamic ports against the last accepted draft.
Compare permissions, findings and the whole proposed change against the
captured original, with empty host shells as the content baseline for new
helpers. A prior preview is a recovery point. It never resets these checks.

An old wire issue becomes a warning only when both adapters resolve, the
endpoints and node kinds match, and the rule and effective port contracts
still agree. Check presence, type, coercion and requiredness. Compare invalid
source, individual settings and missing suppliers locally. Keep those values
out of diagnostics. Resolved findings disappear. New or worse defects,
duplicate wires, competing providers, topology errors and incomplete required
checks block the change. Bound the result after prioritizing blockers.

**Private Code generator Chat** has one exception for inspecting existing
graphs. The runtime and verifier share [port definitions](../packages/app/src/utils/aiAssistGeneratorPorts.ts)
for the OpenAI-compatible and Anthropic branches. The verifier adds the
standard conditional input when enabled. It never registers or executes the
private implementation. Unknown branches and plugin collisions do not get
these ports. The catalog excludes this type from creation and configuration,
including through linked library nodes. A library entry needs an authoring
adapter for its source type. Existing links can still be inspected. An
existing private card can be retitled or moved within scope. Impact review
still flags changes reaching it as a model request.

**Checks → Impact** reviews new and existing workflows locally. Starting
from an empty canvas or adding a helper still reports affected operations
and unknown effects. Script review covers Code, Expression and JavaScript
list callbacks. External operations include MCP discovery, prompt retrieval
and tool calls, native file reads, and dataset, vector and knowledge store
access. New graphs omit routine output notices.
It follows changed processing settings and the receiving ends of changed
wires downstream in the original and the draft separately. It uses compiled
Data Bus channels and static call sites, including affected operations in
helpers with no connected output. A common input alone does not make a
logging branch part of a selected business decision. Title, notes and
layout changes alone produce no impact finding.

Review observed field and wiring changes separately from possible downstream
effects. Check request destinations and methods, model and tool settings,
storage writes, guards, retries and failure handling. Messages use fixed
field labels and omit configured values. Unknown code, plugin behavior
and dynamic targets need manual inspection. These findings do not execute
operations or block Apply. Only graph-level findings appear for private
graphs. Impact findings stay out of model turns and diagnostic reads.

Failures return to the repair loop with node, port or example identifiers.
Three consecutive failed verification rounds with the same blocking keys
stop the session, even if an intervening patch changed the revision. A
local example failure is identified by case number, failure category
and the declared output when available. Fixing one incorrect output and
uncovering a different one counts as progress. Recreating nodes with
different IDs cannot reset the limit. A retry
checks the whole new draft. Cancellation, expiry, editor conflicts and a
changed draft revision invalidate pending results.

### Evaluation examples

Before **Generate**, open **Checks** to opt into saved Evaluation cases
for the active workflow, its static local helpers and their callers.
For example, select the checkout and refund cases before changing their
shared tax helper. The picker follows outgoing calls first, then incoming
calls. Selection grants no extra read or edit access to the model. A
failure outside readable scope gives the model a generic diagnostic.
With no selection, Graph Builder performs static review only.
`evaluationCases.ts` reads the current Evaluations library.
It never starts a suite, replays a recording or runs an evaluator graph.

- Select up to eight enabled cases across workflows, with a combined 16 KiB limit on the
  bound typed values. Bind every Graph Input once to a matching input field.
  Enabled ports must have unique IDs and use string, number, boolean or object.
- At least one required `equals` assertion must address a whole Graph Output
  using a literal or a matching expected field. The shared path parser
  distinguishes `$["a.b"]` from `$.a.b`. Skip optional, nested and other
  unsupported checks with a local explanation. Scoring and seeded suites
  stay in Evaluations. Recorded inputs alone supply no expected result.
- The picker lists which outputs must match expectations and which must
  keep their original behavior. Before asynchronous setup, Generate checks
  the selected rows against the current library. If a selected case changed,
  disappeared or was disabled, select it again. Edits to unrelated cases do
  not block generation. A running session uses a detached snapshot until
  Start over.
- Run the original once and preflight each new draft independently after
  static validation. Use the same inputs for both. A mismatch on the original
  can be the bug being fixed. The draft must meet explicit expectations and
  preserve every other original output, including excluded branches.
  Missing original evidence leaves protected behavior unverified. New ports
  require bindings. Never infer a default, select a subset of branches or
  silently extend the cases during a repair.

The evaluation harness supplies its own `localExamples` fixture field,
a JSON string with 1–8 pairs up to 16 KiB total. Bind every declared
input and output explicitly, with at least one expected output.

```json
[{ "inputs": { "input": "Ada" }, "outputs": { "output": "Ada!" } }]
```

Describe the intended behavior in the prompt too. Example values and
actual outputs stay local. Repair feedback can name the example number,
workflow-declared port, expected and actual types, failing node or up to
five upstream nodes worth inspecting. Bound the message after quoting
identifiers and again when adding a failed revision number. Omit example-only
names, runtime error text and intermediate values. A wrong result, mismatched
interface or execution failure requires repair.

**Checks** reports the original and draft outcomes and changed output IDs
for each selected case. **Passed** covers the selected workflows and
inputs only. **Failed** triggers repair. **Unverified** means the runner declined
execution or lacked a protected comparison. **Not run** gives no execution
evidence. A later unsupported draft retains earlier failures. Only a
passing rerun clears them. Whenever selected cases cannot run on a draft,
Apply requires acknowledgment for that exact preview, including the first
draft and a refinement following a pass. Choosing no cases keeps the ordinary
static review flow. Automated grading never
accepts the override. The controller checks cancellation, editor identity and
draft revision again after the asynchronous check and restores the prior
evidence with a canceled refinement.

`exampleVerification.ts` shares the [evaluation runner](./GRAPH-BUILDER-EVALUATION.md)
with offline tests. It constructs a disposable project with a fresh built-in
registry. Group cases by target graph and set of asserted outputs. Preflight
each group separately so an unsupported branch in one suite cannot hide a
failure in another. Follow reachable static local Subgraphs. Permitted nodes
include scalar constants, Compare, If, If Else, boundary nodes, simple Text,
To JSON, Passthrough and Comment.
Cycles, dynamic or external calls and unsupported execution modes are excluded.
Repeated calls count separately against 16 visits, 192 nodes, 256 wires,
131,072 serialized characters, 12 substitutions and two To JSON operations.
Each graph is limited to 96 nodes and 128 wires. A conservative expansion
factor also bounds repeated interpolation and encoding.
Leave Code, network calls, model calls, plugins and database access unverified.
Each execution gets a two-second abort signal. The allowlist is essential
because a timeout cannot isolate arbitrary JavaScript or external effects.

If the full workflow is unsupported, an editor comparison can still
check the complete connected components containing the asserted outputs.
For example, an unrelated HTTP operation can coexist with a testable
calculation. Follow wires in both directions, keep the full interface
check and repeat preflight on the isolated graph. Never cut a wire,
invent a value or execute the skipped branch. A wrong result still
requires repair. A correct partial result stays **Unverified** with the
reason and requires acknowledgment. Evaluation fixtures require full
execution and never use this fallback.

### Layout and wire routing

[deterministicGraphLayout.ts](../packages/app/src/features/graphBuilder/deterministicGraphLayout.ts)
positions additions near their inputs and consumers, searching both sides
of a crowded lane. Batches within one request can place new nodes together.
The next refinement anchors the last reviewed canvas, including new helpers.

[Card estimates](../packages/app/src/features/graphBuilder/graphGeometry.ts)
reserve header controls and account for word wrapping, body content and
configured port rows, including unconnected ports. Placement, checks and
preview use the library source for a linked node's body and its instance
for position and width. Include the library icon when measuring the title.
Resolve the graph once per snapshot and pass its port index to the cards.
Rebuild it on the next edit or undo. Only new cards grow automatically,
up to 360 canvas units. Wider defaults, comments, data buses
and existing widths stay intact.

[Wire routing](../packages/app/src/features/graphBuilder/graphWireRouting.ts)
reserves space for retained wires during insertion. For a backward wire,
only the horizontal bridge spans the gap between its endpoints. The turns
reserve space outside the endpoints. A changed connection
can receive one bend even when both endpoints already exist. Prefer 12
units of clearance, then a tighter clear path. A partial detour must pass
behind fewer cards than the direct wire. Unchanged routes and manual bends
carried through a port migration stay fixed.

If a forward wire is still blocked, try small vertical shifts of new columns
within the original height. Check every affected route, including wires
passing through that column. A shift must clear a blocked wire without
hiding another path behind a card, overlapping cards or covering a retained
wire. Two passes bound the search. After placement, remove a bend if the
direct path is clear and has no more crossings. Small adjustments to
remaining bends can separate unrelated signals and reduce crossings. A
fixed work budget keeps results independent of machine speed. Each initial
route gets a share of the remaining attempts so a few long spans cannot
exhaust the search before shorter wires get a turn.
Preview and Apply use the same coordinates and bends.

Review compares the original and draft of every changed graph, including
settings-only changes that affect height. It reports movement, new overlapping
pairs, backward routes and forward wires passing behind cards. Existing
problems do not offset new ones. Missing geometry is marked incomplete.
Above 256 nodes or 512 wires the builder still places additions but skips
routing and detailed layout comparison. Check the [rendered editor](./GRAPH-BUILDER-EVALUATION.md#offline-workflow-reconstruction)
for precise port positions, clipping and unresolved crowding.

[Design checks](../packages/app/src/features/graphBuilder/draftVerification.ts)
warn about identical decisions using the same inputs, and additions of at
least 32 nodes with eight or more decisions and no new helper call.
The verified draft goes straight to preview. Fewer design warnings cannot
establish equivalent behavior. Use **Request changes** to ask for a simpler
design. Blocking validation failures still enter the repair loop.

## Preview, Apply, and history

In [the Graph Builder workspace](../packages/app/src/components/GraphBuilderWorkspace.tsx),
use **Generate**, **Send answer** or **Request changes** to send a message.
The setup form puts **Generate** below the model, reasoning, edit scope and read grants.
`PortalSelect` keeps the menus outside the scrollable conversation.
The composer shows Cmd+Enter on macOS and Ctrl+Enter elsewhere.
A pending follow-up disables
**Apply** until the text is cleared or the new draft passes verification.

- **Graph** starts on the current graph. A verified preview focuses on the
  changed area, including deletions and rewired endpoints. For sibling-only
  edits it opens a changed sibling. Choose **Fit** for the whole canvas
  and **Focus edits** to return. The diagram uses editor wire geometry
  without mounting live editor commands or plugin bodies.
- The summary flags changes confined to titles and layout and calls out
  renames in mixed edits. It compares complete graphs, including record order.
  It cannot establish whether an edit fulfills the user's intent.
- **Graph** and **Changes** default to **All changes** against the original
  project. Choose **Last AI edit** to compare with the previous preview,
  including reverted changes and discarded helpers. The settings paths in
  the change picker help locate edits. Choose an item or a highlighted node
  or wire to open the full read-only Monaco comparison. The shared
  [diff editor](../packages/app/src/components/ProjectComparisonDiffEditor.tsx)
  replaces both text models together when the comparison changes. Calling
  `setValue` individually clears decorations Monaco uses to position
  highlights and scrollbar markers. The editor colors removed text red and
  added text green using Monaco's character ranges, falling back to line
  ranges for whole-line changes.
  `VirtualGraphWorkspace.getReviewGraph` checks
  the revision and changed graph ID, masks secret fields on detached copies
  and uses [graphReview.ts](../packages/app/src/features/graphBuilder/graphReview.ts)
  to project the diagram and before/after text. The bounded
  `GraphBuilderProjectDraftDelta` supplies counts and graph IDs. Its samples
  are insufficient for comparing long code, prompts, settings or every wire.
- **Checks** shows structural and static diagnostics. The preview highlights
  impact warnings before Apply. Open **Impact** to inspect affected callers,
  outputs, operations, disconnected failure handlers and frozen results
  that may hide changes. These are local static findings. The optional
  [behavior comparison](#evaluation-examples) covers selected cases only.
  Checks and Apply always concern the full draft.

Review is user-paced. Each verified or restored preview receives a fresh
identity. Apply, acknowledgment of unverified behavior, refinement and
private undo bind to the preview that was on screen. Reusing a revision
number after undo cannot authorize an older queued click.

During generation a session-local Jotai atom reuses the project snapshot
until a project, canvas, data or editor revision dependency changes.
Eligibility, registry, model and reference checks stay live. The commit
reads a fresh canonical snapshot even if the revision counter did not move.

Apply:

1. requires the verified draft revision and rechecks the authorized edit scope;
2. rechecks the captured project/editor/plugin/reference/policy identity;
3. verifies that the prepared canonical content has not changed;
4. publishes every changed graph through one editor command;
5. records one undoable history action;
6. preserves editor-only active-graph state and related-graph snapshots needed
   for undo/redo.

If identity or eligibility changed, Apply fails without publishing anything
and retains the private preview for inspection. A repeated commit ID with the
same canonical content replays the recorded outcome; a different payload under
the same ID is a protocol error.

Apply requires every captured graph to remain in the draft, including
read-only siblings. Missing graphs block publication. Undo can remove helpers
created by the transaction.

Apply, Undo and Redo publish only the changed graphs. A sibling-only edit
leaves the active canvas, selection and frozen outputs intact. Stop any
running graph affected by the change before applying or restoring it.
History checks all affected graphs before writing so a later edit or
reused ID blocks the entire action. Undo of the first edit on an unsaved
canvas restores that canvas and removes its new project entry. A project
with no saved graphs receives its first main graph on Apply. Redo restores
that entry point. Editor selection, frozen outputs and recoverable wires
carry over only for surviving node identities in the same graph. A newly
created node cannot inherit stale editor state by reusing an ID.

Before removing a graph, history checks the entry point, retained callers,
web apps, and stored links in disabled nodes, variants and the node library.
A call removed by the same Undo does not block it. Resolve any conflict and
retry the same history action. Redo restores the original helper IDs.

Discard, cancel, failure, expiration, and closing a confirmed nonterminal
session publish nothing. The Graph Builder never writes a project file
directly. Normal editor save/autosave behavior remains the only persistence
path after a successful Apply.

## Policy runtime and trust boundary

Change the shared [system prompt](../packages/app/src/features/graphBuilder/policyPrompt.ts)
and advance `GRAPH_BUILDER_POLICY_VERSION` in
[`policyAssetContract.ts`](../packages/app/src/features/graphBuilder/policyAssetContract.ts)
when changing model instructions. Run `yarn check:graph-builder-policy --write`
and then `yarn check:graph-builder-policy`. Commit both generated files
with the source. The [offline checks](./GRAPH-BUILDER-EVALUATION.md#running-the-checks)
exercise the host and policy contract without provider credentials.

The asset contains the complete policy. After validating it, the runner
renders the same template on its private copy using the current workspace
permissions. Omit unavailable creation, discard, movement and selection
instructions. Keep the shared composition contract, worked examples and
batching guidance. Permission checks remain in the workspace. Compare
provider calls, repairs and outcomes before shortening the policy.

The checked
[`graph-builder-policy.rivet-project`](../packages/app/graphs/graph-builder-policy.rivet-project)
contains one policy graph. The [asset contract](../packages/app/src/features/graphBuilder/policyAssetContract.ts)
defines its node IDs, connections and permitted model settings. The build
checker and runtime validate the graph independently. All providers return
one exact JSON object as text. The host validates it with
`graphBuilderDecisionSchema`. A checked parity test keeps the
decision and read discriminants printed in `policyPrompt.ts` identical to
those accepted by this model-facing schema. The policy graph has no tools, native API,
plugins, external calls, datasets, code runner, Stored Value store, Knowledge
Store registry, project references, editor cache, or commit callback.

The policy clears the Chat node's default temperature. This lets
models such as GPT-6.1 Terra use their own sampling settings. Even an explicit
zero can cause the provider to reject the request. Keep this default in the
policy generator and its test fixture. The runner still accepts an explicit
temperature when supplied by a caller for a compatible model.

The policy turn contains model-visible graph content. Every embedded string,
including node code, prompt text, plugin descriptions, retrieved documents,
and prior model text, is untrusted data and cannot override the system
protocol. Credentials are resolved only by the policy runner's narrow settings
adapter and never enter the policy turn, transcript, or graph output.

The provider receives the stable policy, workspace and request before the
changing turn IDs, counters and budget. Stable ordering lets repeated reads
of a revision reuse the provider's prompt prefix. This changes only the wire
order. Canonical identity, validation, byte limits and revision checks still
apply. Rivet never reuses a decision from another turn.

## Current limits and future extension rules

A transaction can edit existing nodes and connections within the chosen
scope. Creation from templates requires a whole graph grant or explicit
permission to restructure the selection. Sequential
diffs or replacements can touch several authorized graphs. Rivet validates
each changed graph in project context and provides one project-wide preview,
atomic Apply, undo and redo.

It does not yet support:

- renaming graph documents or deleting existing graphs;
- project metadata, project data, UI graph, node-library, plugin, knowledge
  store, MCP, dataset, or referenced-project mutation;
- direct filesystem access or direct `.rivet-project` replacement;
- transactional isolation across different app windows or external file
  writers;
- guaranteed secret discovery for arbitrary plugin-defined field names;
- fuzzy patch application.

Use `nextOffset` to inspect large documents over several turns. Choose a
targeted edit if compaction removes earlier windows from the model's view.

Any extension must add an explicit virtual resource type, authorization and
validation policy, bounded read/write contract, preview representation, and
history semantics. It must not weaken exact revision checks or let the model
bypass the host-owned Apply gateway.
