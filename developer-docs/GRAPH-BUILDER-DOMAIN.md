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

The main modules are

- [`src/domain/graphBuilder`](../packages/app/src/domain/graphBuilder) for
  model-free schemas, limits, canonical values, deltas, diagnostics, and
  validation contracts;
- [`virtualGraphWorkspace.ts`](../packages/app/src/features/graphBuilder/virtualGraphWorkspace.ts)
  for virtual documents, exact diff application, secret preservation, draft
  revisions, and project-wide deltas;
- [`sessionController.ts`](../packages/app/src/features/graphBuilder/sessionController.ts)
  for the bounded policy loop and lifecycle;
- [`readExecutor.ts`](../packages/app/src/features/graphBuilder/readExecutor.ts)
  for revision-correlated reads and node templates;
- [`authoringCatalog.ts`](../packages/app/src/features/graphBuilder/authoringCatalog.ts)
  and
  [`authoringSemantics.ts`](../packages/app/src/features/graphBuilder/authoringSemantics.ts)
  for registry-aware construction and candidate validation;
- [`draftVerification.ts`](../packages/app/src/features/graphBuilder/draftVerification.ts)
  for static findings and review of separate branches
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

Use `compose` for additions to editable whole graphs. For example, this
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
        {"id": "call", "type": "subGraph", "call": "new:greeting"},
        {"id": "out", "type": "graphOutput", "settings": {"id": "reply", "dataType": "string"}}
      ],
      "connections": [["call", "reply", "out", "value"]]
    },
    {
      "target": "new:greeting",
      "name": "Greeting",
      "nodes": [
        {"id": "hello", "type": "text", "settings": {"text": "Welcome!"}},
        {"id": "out", "type": "graphOutput", "settings": {"id": "reply", "dataType": "string"}}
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
  a graph-local node ID and optional title and settings. Omit defaults.
  A Subgraph's `call` names a target and replaces `settings.graphId`.
- A connection contains the source node, output, destination node and input.
  Prefer port IDs. Where the configured node generates IDs, a zero-based numeric
  index selects the port on the actual instance. Strings always mean literal IDs.
- Split large work into coherent batches within 128 nodes and 128 connections
  per graph per decision and the 256 KiB envelope. Existing nodes cannot be
  overwritten. Use exact document edits for modifications and selected nodes.
- The workspace stages empty helper shells privately, constructs all nodes before
  wiring, checks protected fields and uses the same normalization, scope, delta,
  size, validation and replay gates as document edits. A rejection publishes no
  graph, document, or revision. Acceptance publishes the whole batch together.
- To fix a parsed but rejected composition use `repair-compose` with its
  `patchId`, `baseRevision`, original `target` and `replacement`. Supply a complete
  node with the same ID or `{"index": 0, "connection": ["call", "reply", "out", "value"]}`.
  Only the latest eligible rejection can be repaired. Limits and validation
  apply to the entire corrected proposal. For malformed JSON or larger changes
  resubmit the proposal. After acceptance, repair the current draft instead.

### Editing existing content

Use an exact diff for a targeted edit.

```ts
{
  type: 'apply-patch';
  baseRevision: number;
  unifiedDiff: string;
  summary?: string;
  complete?: boolean;
}
```

The bounded fallback is:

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
It accepts only the five context reads listed below. Extend the decision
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
Credentials stay in Settings. Opening the dialog uses the saved drafting model
and the provider's default reasoning. Changing models resets reasoning.
**Start over** keeps the current choices editable. Closing clears the override.

The picker and editor gateway read the same in-memory selection from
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

- **Selected nodes** is the default with a canvas selection. Only existing
  selected nodes and wires between them can change. Use **Current graph** to
  add nodes or change connections across the selection boundary.
- **Current graph** is the default without a selection. Selecting a broader
  scope retains the selection as context.
- **Additional graphs** allows the current graph and up to 31 explicitly
  chosen siblings. An empty picker disables Generate. The transaction has
  room for 32 graphs including the active one.
- **Allow creating helper graphs** is off by default. Enable it in either
  whole-graph scope to build a workflow with local helpers. A simple request
  can still use just the current graph. Each new helper uses one remaining
  slot. The switch grants no access to edit existing siblings.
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

For existing workflows the preview compares enabled static calls with
the captured project. It checks new edges and guards removed from existing
edges, including paths back through unchanged graphs. An unconditional
cycle of direct local Subgraph calls blocks preview. Follow ordinary
values through Graph Input, Text, Number, Boolean and Compare nodes.
Transforming an argument alone cannot stop recursion. A conditional branch,
potentially excluded input, call that can skip unused outputs or indirect
static route gets a warning when it closes a cycle. The diagnostic shows the call
chain. Unchanged recursion stays usable. A dynamic target alone cannot
prove a cycle.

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
zero. Use `list-project-resources` with kind `node` to search the active
graph by ID, title or type and find the node's YAML start line. Kind `graph`
returns graph paths and access, including graphs outside the first page
and choices omitted from large template lists.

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
its owner survives rejects the whole patch. Deleting the owning node is
allowed. After parsing, the host restores preserved values before candidate
validation.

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

The controller enforces that rule with a private current-revision coverage
ledger keyed by normalized path, document digest, and total UTF-16 length. The
active inline window and every successful `read-virtual-document` body that
was actually retained for delivery to the model add exact offset intervals.
Coverage can accumulate over several policy turns and survives transcript
compaction because the ledger is independent of transcript bodies. Compacted
read summaries neither add nor remove authority.

An unrelated edit can advance the project revision without invalidating
reads of another document. Reuse coverage only while graph identity, access,
path, digest and length match. The write still requires the latest project
revision and gap-free coverage of the exact document. Failed and omitted
read bodies grant no coverage. Refresh missing text before rewriting.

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

Direct YAML authoring removes the need to expose every node setting through a
custom operation schema, but it does not permit the model to invent node
shapes.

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
including CRLF. An explicit setting takes precedence. Existing nodes, the
editor's normal Text defaults and plugin templates are unchanged.

The model can use:

- `search-node-types` for canonical authoring choices;
- `get-node-templates` for complete host-created node objects and their
  current port/specification context;
- `get-diagnostics` for current blocking and advisory findings;
- `list-project-resources` for bounded, non-secret resource metadata;
- `read-virtual-document` for exact graph text.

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
can use the configured template ID in the same edit. The host resolves it
to the allocated ID and gives existing identities priority. The host owns
`inferredOutput*` metadata. The executor determines the JavaScript APIs.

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

Each refinement captures one in-memory checkpoint of the verified draft,
helper identities, replay state, document read coverage and conversation.
After rollback, only reads made before that attempt count toward full
document replacement. The workspace rechecks access and the current
document digest before it credits them. A provider failure,
refusal, cancellation, timeout, stalled attempt or exhausted budget restores
that preview after checking the project identity. The UI explains the
failure and offers Apply on the restored revision. Canceling during a
clarification clears the unfinished answer. Queued answers and verification
results from the canceled attempt cannot replace the restored preview.
Discard, closing the session, project
conflicts and integrity failures never restore Apply. A `no-change` reply
with no edits since the last preview keeps that preview. Returning the
draft to the original project produces a no-change result with nothing
to publish.

Time spent reading a preview is free. A refinement resumes the remaining
work time and shares the provider, token, cost and transcript budgets. One
remaining provider turn is enough to submit a complete refinement.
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
timer; it never extends the wall-clock deadline. An applied edit resets the
consecutive repair streak while total repair attempts remain in metrics. The
read bodies retained by turn-size fitting are sent once through
`contextResults` on the immediately following provider call and are omitted
from that call's transcript copy to avoid duplication. After the immediate
slot is cleared, current-revision read bodies may return to transcript history
for follow-up work. After a revision change, matching document
reads may remain available. Dynamic ports, catalogs and other stale results
are compacted. Edit proposals and results enter the transcript as bounded
summaries with a digest. The result retains the patch ID for targeted repair.

The catalog fingerprint and host-generated turn use the bounded authoring
serializer. The controller still budgets 96 KiB of transcript and 256,000
UTF-8 bytes per turn. The runner enforces the 256 KiB envelope limit.
Individual read payloads and model decisions retain their own strict schemas.
A replacement body may exceed the 16,384-character setting limit when the
entire decision fits.

## Draft verification

Every accepted document edit passes structural validation. An unfinished
node can still be awaiting its inputs. On completion, `validateForPreview`
rechecks every changed graph and `draftVerification.ts` checks the effective
nodes after prefab resolution and Data Bus compilation. It checks declared
built-in settings, local Subgraph targets, JavaScript and expression syntax,
required and conditional inputs, used Passthrough channels and enabled,
connected Graph Outputs. Graphs without declared outputs remain valid.

Compare findings against the captured project. Unchanged static defects and
fully resolved port defects on unchanged wires and endpoints appear as
warnings. A different invalid script or a newly broken output blocks preview.
Scope, identity, topology and incomplete structural checks remain mandatory.
Edits to disconnected branches outside the selection, or across separate
branches of an existing graph, get a review warning under a wider grant.

Failures return to the repair loop with node, port or example identifiers.
Three consecutive failed verification rounds with the same blocking keys
stop the session, even if an intervening patch changed the revision. A
local example failure is identified by example number and failure category.
Recreating nodes with different IDs cannot reset that limit. A retry
checks the whole new draft. Cancellation, expiry, editor conflicts and a
changed draft revision invalidate pending results.

### Evaluation examples

Only the evaluation harness supplies local examples. Interactive generation
checks structure and settings without executing the workflow. The fixture
field `localExamples` contains a JSON string encoding an array using
every Graph Input and Graph Output ID of the active graph. Each example
requires at least one expected output. Use 1–8 examples, up to 16 KiB total,
with string, number, boolean or object values.

```json
[{ "inputs": { "input": "Ada" }, "outputs": { "output": "Ada!" } }]
```

Describe the intended behavior in the prompt too. Example values and
actual outputs stay local. Repair feedback can name the example number,
workflow-declared port, expected and actual types, failing node or up to
five upstream nodes worth inspecting. It omits example-only names,
runtime error text and intermediate values. A wrong result, mismatched
interface or execution failure requires repair.

If a later edit prevents testing, the evaluation retains the earlier failure
and rejects the unverified revision. A passing rerun clears that failure.
Only successful Core executions earn a passing count. The count covers the
active graph and supplied examples alone, even in a multi-graph edit.

`exampleVerification.ts` shares the [evaluation runner](./GRAPH-BUILDER-EVALUATION.md)
with offline tests. It constructs a disposable project with a fresh built-in
registry. Only the active graph and reachable static local Subgraphs
enter that project. Permitted nodes include scalar constants, Compare, If,
If Else, boundary nodes, simple Text, To JSON, Passthrough and Comment.
Cycles, dynamic or external calls and unsupported execution modes are excluded.
Repeated calls count separately against 16 visits, 192 nodes, 256 wires,
131,072 serialized characters, 12 substitutions and two To JSON operations.
Each graph is limited to 96 nodes and 128 wires. A conservative expansion
factor also bounds repeated interpolation and encoding.
Leave Code, network calls, model calls, plugins and database access unverified.
Each execution gets a two-second abort signal. The allowlist is essential
because a timeout cannot isolate arbitrary JavaScript or external effects.

### Layout and wire routing

[deterministicGraphLayout.ts](../packages/app/src/features/graphBuilder/deterministicGraphLayout.ts)
positions new nodes by dependency and orders branches using their neighbors'
ports. Normalization uses one isolated project copy. Each graph identifies
its additions against its own original nodes, so IDs reused across helpers
remain independent. The original snapshot anchors existing nodes and wires.
Later batches can reposition earlier additions to the same graph. A single
saved bend can avoid an intervening card on generated wires. Routing work is bounded and
long or crowded paths can still cross nodes. Layout and review share
[card estimates](../packages/app/src/features/graphBuilder/graphGeometry.ts)
based on configured ports, titles and body type. Preview uses the draft
coordinates and bend points. Apply does not run a second layout.

Preview estimates forward wires that pass behind unrelated cards using
the same geometry. It inspects wires touching newly added nodes and skips
graphs above 256 nodes or 512 wires. Treat this as a review hint. Confirm
actual port positions and paths in the editor.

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

- **Graph** starts on the current graph. A verified preview highlights added,
  changed and removed nodes and wires. Switch among changed graphs, pan,
  zoom or choose **Fit**. The diagram uses the editor's wire geometry and
  avoids mounting live editor commands and plugin node bodies.
- **Changes** compares the original project with the entire draft, including
  all follow-ups. Choose an item or select a highlighted node or wire to open the
  read-only Monaco comparison. `VirtualGraphWorkspace.getReviewGraph` checks
  the revision and changed graph ID, masks secret fields on detached copies
  and uses [graphReview.ts](../packages/app/src/features/graphBuilder/graphReview.ts)
  to project the diagram and before/after text. The bounded
  `GraphBuilderProjectDraftDelta` supplies counts and graph IDs. Its samples
  are insufficient for comparing long code, prompts, settings or every wire.
- **Checks** shows structural and static diagnostics. Runtime behavior stays
  unverified until the user tests the graph separately.

Review is user-paced. Apply and refinement bind to the exact preview that
was visible when the action was requested. A queued click cannot publish a
newer preview, even if rechecking produced the same revision number.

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

Apply, Undo and Redo publish only the changed graphs. A sibling-only edit
leaves the active canvas, selection and frozen outputs intact. Stop any
running graph affected by the change before applying or restoring it.
History checks all affected graphs before writing so a later edit or
reused ID blocks the entire action. Undo of the first edit on an unsaved
canvas restores that canvas and removes its new project entry.

Before removing a graph, history checks the entry point, retained callers,
web apps, and stored links in disabled nodes, variants and the node library.
A call removed by the same Undo does not block it. Resolve any conflict and
retry the same history action. Redo restores the original helper IDs.

Discard, cancel, failure, expiration, and closing a confirmed nonterminal
session publish nothing. The Graph Builder never writes a project file
directly. Normal editor save/autosave behavior remains the only persistence
path after a successful Apply.

## Policy runtime and trust boundary

The checked
[`graph-builder-policy.rivet-project`](../packages/app/graphs/graph-builder-policy.rivet-project)
contains the minimal LLM policy call. The host currently uses the conservative
exact-JSON text variant for every provider, then validates the result with
`graphBuilderDecisionSchema`. A checked parity test keeps the
decision and read discriminants printed in `policyPrompt.ts` identical to
those accepted by this model-facing schema. The policy graph has no tools, native API,
plugins, external calls, datasets, code runner, Stored Value store, Knowledge
Store registry, project references, editor cache, or commit callback.

Both policy variants clear the Chat node's default temperature. This lets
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
scope and create nodes from templates with graph-level permission. Sequential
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

Very large documents can require several `nextOffset` continuation reads over
several policy turns. Only successful read bodies retained for actual model
delivery add coverage; turn-size-rejected bodies do not. Once the current
path/digest/length ledger covers the full document, later transcript
compaction does not revoke that authorization. Any accepted edit advances the
revision and resets all accumulated coverage, so a later replacement must
cover the new canonical document again.

Any extension must add an explicit virtual resource type, authorization and
validation policy, bounded read/write contract, preview representation, and
history semantics. It must not weaken exact revision checks or let the model
bypass the host-owned Apply gateway.
