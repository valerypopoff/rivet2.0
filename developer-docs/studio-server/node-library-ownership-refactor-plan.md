# Node Library ownership and history refactor

Status: implemented and locally qualified, 1 December 2026. The implementation
and validation record is below. This follows the completed [integrity fixes](node-library-integrity-fix-plan.md)
and their [audit](node-library-integrity-audit.md); it does not reopen or replace
that work.

## Goal and baseline

Make library operations explicit, make incomplete history entries harder to
construct, and give transfer rules a clear owner. Preserve functionality,
existing safeguards, project compatibility and production endpoint performance.

Start with explicit library operations, then strengthen history contracts. Finish
by verifying the existing transfer policies; do not require another extraction
where the paths intentionally differ. Do not introduce a general command
framework, another state store, a universal graph walker or a library service on
the server. Source operations remain outside command history, as they are today;
this work does not add Undo/Redo for editing the library itself.

The baseline is the current working tree on `develop`, whose committed HEAD at
planning time is `b92f5ebbc90cea64b85b7ebe45e17f71350fbe16`. The tree also contains
the integrity fixes and Project connections changes. Record the relevant diff
before implementation; compare against those fixed files, not against HEAD's
older behavior. Preserve unrelated changes. This plan authorizes neither a
commit nor a deployment by itself.

## Ownership before and after the refactor

Paths in this table are relative to `packages/app/src/`.

| Concern                                                                     | Previous owner                                                                            | Implemented owner                                                                                             |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Source creation, editing, deletion, duplication and paste decisions         | `components/NodeLibraryBuilder.tsx`                                                       | Explicit operations in `domain/nodeLibrary/nodeLibraryOperations.ts`, invoked through `state/nodeLibrary.ts`  |
| Fresh workspace checks and atomic source/graph/recovery publication         | `state/nodeLibrary.ts`, accepting an arbitrary callback                                   | The same state owner, accepting only supported operation requests                                             |
| Selection, editor opening, coordinates, keyboard handling and notifications | `components/NodeLibraryBuilder.tsx`                                                       | Remain in the component; use committed operation results                                                      |
| Capture and restore preparation                                             | `domain/nodeLibrary/nodeLibraryHistory.ts`                                                | Keep this module independent of React/Jotai and command-stack types                                           |
| Recovery-map types and pure helpers                                         | Mixed with the atom in `state/recoverableNodeConnections.ts`                              | `domain/graphEditing/recoverableConnections.ts`; the state module keeps the atom and compatibility re-exports |
| Restore state adapter and hook                                              | Mixed into the history domain module                                                      | `state/nodeLibraryHistory.ts`, with the existing live-registry lookup                                         |
| History entry construction and ordering                                     | Individual commands and `features/graphBuilder/editorGateway.ts`                          | Same owners, using required capture contracts and shared preparation                                          |
| Clipboard capture, link preservation and materialization                    | `domain/graphEditing/graphClipboardActions.ts`, clipboard hooks and existing Core helpers | Retain these owners and verify their distinct policies; no new transfer module is required                    |

Core's `NodePrefabResolver.ts` and `NodePrefabReferences.ts` remain authoritative
for definition validity and current/variant reference enumeration. Do not copy
those rules into the new App operations. The existing managed-save validator
remains authoritative at the save boundary.

### Corrections from reassessment

- `buildEditNodeAppliedData` currently produces data before captures are added.
  Give that intermediate value its own type; require captures only on complete
  history entries. Do not insert dummy empty captures to satisfy TypeScript.
- Moving the restore atom alone does not make preparation state-independent:
  recovery helpers currently import their state module. Move their existing
  implementations once, and keep compatible re-exports for unaffected callers.
- The edit command restores related graphs before the active graph. Graph
  Builder restores the active graph first. Keep both orders and their existing
  current-state inputs; a common graph-set orchestrator is unnecessary.
- Static-data updates already have asynchronous cache persistence. Preserve
  their existing non-awaited invocation after a successful source update;
  atomic graph preparation does not make that cache write atomic too.
- Clipboard capture, history capture, node paste and graph paste have different
  contracts. Preserve them instead of making them share a new policy engine.

## Behaviors that must survive every stage

| Area            | Preservation requirement                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ownership       | Reject a retired project/session/workspace and read-only editing. Rejection must not change project, graph, recovery, selection, editor or history state.                                                      |
| Live graph      | Reconcile the active graph overlay, not its older saved snapshot; prepare every affected graph before publishing any of them.                                                                                  |
| Library edits   | Retain source and instance identity, geometry, variants, defaults, settings and stable Code output IDs. Merge stale rendered edits with the current source as today.                                           |
| Canvas changes  | Preserve Alt-drag creation, move, resize and alignment. The callback currently upserts supported new sources; omitted nodes are not a deletion request.                                                        |
| Deletion        | Count current and inactive variant references across all graphs, including disabled nodes. Keep mixed-selection partial deletion, blocked-use notifications and accepted-selection cleanup.                    |
| Ports           | Unknown definitions/ports retain existing wires; they do not authorize restoring parked wires. Known removed ports still retire their wires.                                                                   |
| History         | Current valid definitions win. Restore an absent definition only from its exact valid capture. Do not overwrite a malformed current definition or invent a replacement.                                        |
| Failure         | Preparation failure leaves both history stacks and all affected graph/project/recovery state unchanged. Preserve the unavailable-plugin error and retry path, and unrelated exception semantics.               |
| Existing damage | Tolerant history capture permits deletion and repair. Existing unresolved selections may be retained or reduced, but not duplicated as new damage. Clipboard capture retains its stricter requirements.        |
| Transfers       | Same-project links continue sharing current definitions. Cross-project node paste materializes its captured sources; graph paste retains definitions with collision-safe remapping. Include inactive variants. |
| Persistence     | Keep file/clipboard formats, saved project behavior, unsaved-state handling, save conflicts and receipt replay unchanged. Do not silently repair user files.                                                   |

Preserve notification wording, keyboard eligibility, focus behavior and accepted
versus rejected/no-op results unless a separate, demonstrated bug requires a
separately reviewed change. Moving code is not permission to normalize these
behaviors.

## Stage 0: establish the behavior checks

Do this before moving production logic.

1. Inventory all callers of `updateNodeLibraryState`, all canvas-change producers,
   all history capture producers and all restore consumers. Currently the
   library component is the production caller of the arbitrary updater. The
   canvas also receives changes from `useDraggingNode`, resize and
   `nodeCanvas/MultiNodeAlignmentToolbar`.
2. Characterize each source action through the actual state boundary. Reuse
   `state/nodeLibrary.test.ts`; add only uncovered scenarios. Cover stale owner,
   read-only state, consecutive edits before render, live-overlay reconciliation
   and a failure in a later graph after an earlier graph prepared successfully.
   Include a replacement using the same project ID with a new editor-session
   revision. A live graph absent from the stored graph map must not become a new
   persisted graph merely because the library was edited.
3. Protect less obvious UI semantics: Alt-drag creates new sources; stale canvas
   changes preserve unrelated newer source fields; callbacks do not delete
   omitted sources; mixed blocked/allowed deletion keeps blocked selections;
   duplication and paste preserve their current positions, IDs and skipped-type
   reporting. Test wholly blocked deletion and empty/no-op requests as well.
   Include mixed deletion whose allowed part fails reconciliation: preserve the
   blocked-use notification and the absence of partial graph/source changes.
4. Characterize editing a Code source and editing source-associated static data.
   Preserve `prepareCodeOutputEdit`, `mergeNodeEditorChange` and the ordering in
   which `newData` is passed to `useSetStaticData` only after a successful source
   update. It updates in-memory data and dirty state, then persists the cache
   asynchronously with project-ownership checks. Do not add an await, roll back
   an accepted source edit after cache failure, or change that error handling.
5. Inventory history entries that can restore whole nodes, graphs or related
   graphs. Include Add, Delete, Paste, both Duplicate commands, Edit,
   Edit-with-connections, Resize and Graph Builder. Position/width-only patches
   that cannot restore a library selection need no new capture.
6. Reuse the existing history, graph clipboard and keyboard regression suites.
   Establish a passing baseline for the exact selected tests. Record failures
   separately; do not weaken assertions to make the extraction pass.
7. Seed existing Undo and Redo entries before a library source operation and
   verify that it neither records a new command nor clears those entries.
   Keep the distinction between editing a source in the library and restoring
   an instance through a graph command.

History stacks currently use in-memory `projectScopedAtom` state and retain
command objects. Their production consumers do not serialize them as a saved
project format. Recheck that inventory at implementation time. Do not add a
legacy history decoder, erase history or change project formats to satisfy new
TypeScript requirements.

Exit: current behavior is recorded and the missing contract cases pass on the
pre-refactor tree. These tests should use public operations/state and observable
results, not assert source-text layout or private helper call counts.

## Stage 1: explicit library operations

### 1A. Define a small operation API

Introduce `domain/nodeLibrary/nodeLibraryOperations.ts`. Use a discriminated
request union and narrowly typed results for the existing operations:

- Create a source from an already prepared node.
- Update a source by prefab ID and expected source-node ID.
- Apply canvas source changes, preserving the existing merge and upsert rules.
- Delete selected source-node IDs, returning actual deletions and blocked uses.
- Duplicate a source.
- Paste copied nodes as new sources, returning created IDs and skipped counts.

The exact function names may follow repository conventions. Do not expose an
arbitrary `update(prefabs)` callback through the public API. Do not offer a generic
replace-library operation as a shortcut for canvas edits. A small tagged request
union is sufficient; do not add an operation registry, generic dispatcher
framework or injectable service object.

Preparation receives the current project, live graph and plain operation inputs.
Do not call a helper pure if it allocates IDs or invokes plugin node factories.
Keep those calls at their current synchronous action boundary and execute them
once, after the applicable ownership check. In particular, canvas upserts
allocate a prefab only after deciding that its source is genuinely new. No
factory calls during render, dry runs, retries or once per affected graph.

Reuse `buildNodePrefab`, `createPastedNodeLibraryPrefabs`, `getNodePrefabUsages`
and the existing edit helpers. Keep deletion eligibility and source-type rules
beside the operations that rely on them. Keep warnings as result data for the UI,
including blocked-delete information when later reconciliation fails; preserve
the original exception identity when propagating that failure. Do not add a
global error protocol or duplicate deletion rules to support this one outcome.

### 1B. Preserve one transaction owner

Adapt `state/nodeLibrary.ts` to accept the request plus the existing owner
identity. Retain project ID, node-editor session revision, workspace and
read-only checks. Retain the current library mutation registry input; history's
live-registry lookup is a separate existing contract, not a reason to silently
change source-edit registry timing.

Inside the synchronous operation:

1. Check current ownership before work that can change state.
2. Read the current project and live graph, and evaluate operation-specific rules
   against that state. In particular, deletion must use the live overlay.
3. Prepare the source changes, then all affected graph and recoverable-wire
   changes with the existing reconciliation helper.
4. Publish project, graph and recoverable connections only after preparation
   succeeds completely.
5. Return committed IDs/results for the component to update selection, editor
   state and notifications. Preserve existing rejection/exception behavior.

Keep the current empty-library representation and handling of no-ops. Do not add
awaits, locks, workers, subscriptions or a second copy of project state. Preserve
the difference between ignored/rejected requests and accepted requests that
happen to leave the same values; do not infer acceptance from object equality.
Retain the current all-graph reconciliation and active-overlay coverage. Do not
combine this extraction with incremental reconciliation or skip existing work
solely because an operation appears to affect only one source.

### 1C. Migrate the component action by action

Migrate source edit and canvas changes first, then create/duplicate/paste, then
delete. After each group, run the relevant characterization tests. Keep the
existing canvas and node-editor interfaces; an adapter may translate their
callbacks into explicit requests.

`NodeLibraryBuilder.tsx` retains rendering, pointer-to-canvas conversion, focus,
keyboard filtering, viewport restoration, notifications and selection/editor
updates. Blocked deletion warnings still appear even when other selected
sources were deleted or their reconciliation failed. Keep that information
available on the failure path without duplicating the deletion rules. Ignore
stale callbacks as before. Update selection/editor state from what actually
committed, not the originally requested IDs.

Do not mechanically move the entire component into a new hook. Extract a small
controller only if it removes actual repeated state/action wiring after the
operation migration. Remove the arbitrary updater once all callers and tests
use explicit operations; do not retain two permanent write paths.

Exit: every library write uses a supported operation, state tests establish
atomicity and owner guards, and the browser can still create/edit/duplicate,
Alt-drag, paste and delete sources with unchanged interaction behavior.

## Stage 2: stronger history contracts

### 2A. Separate preparation from state publication

Keep capture, preparation, minimal input types and `NodeLibraryRestorationError`
in the existing domain history module. Move its Jotai write atom and hook to
`state/nodeLibraryHistory.ts`. The state-independent module must not import React/Jotai,
state atoms or `GraphCommandState`. `Command.ts` can import the domain error class;
it must not import the restore adapter through that dependency.

Also move the existing recovery-map types and pure helpers from
`state/recoverableNodeConnections.ts` into
`domain/graphEditing/recoverableConnections.ts`. Leave the project-scoped atom
in the state module and re-export those helpers/types there for existing state
consumers. Point `nodeLibraryHistory.ts` and `nodePrefabConnectionRecovery.ts`
directly at the domain module. Move the implementations unchanged; do not copy
them or rewrite every unaffected import. This removes the transitive state
dependency instead of merely hiding it behind a renamed file.

Keep one runtime `NodeLibraryRestorationError` class. A re-export may preserve an
import path, but a second class would break the existing `instanceof` handling.

Replace the full command-state dependency with the exact data preparation
needs: project, current nodes/connections, recovery data and referenced projects.
The adapter supplies the live registry at restoration time. Keep its current
atomic publication and error handling; do not move validation after writes.

### 2B. Require complete new history entries

Require before/after library captures where a command can restore library
selections, including `EditNodeAppliedData`. Require the library capture on
`GraphBuilderHistorySnapshot`. An explicit empty capture is correct for a state
with no library selections; an absent field is not a substitute.

Separate `buildEditNodeAppliedData`'s pre-capture return type from the completed
entry type, for example `PreparedEditNodeData` and `EditNodeHistoryData`.
`captureLibraries` must accept the former and return the latter; first apply,
merge, Undo and Redo must consume the completed type. Do not add `{}` placeholders
to the intermediate builder. Most other commands already require their single
`library` capture; retain that shape instead of adding unused before/after pairs.
The generic stack erases command-specific types, so enforce these contracts at
the producers and restore entry points, not through a new global stack rewrite.

Use a small typed constructor/helper only where it removes repeated capture
assembly. Keep command-specific data, timestamps, merge windows, history order
and stack ownership in their current modules. Do not redesign all commands or
replace the existing generic command registry.

Migrate every producer before removing optional-field fallbacks such as
`beforeLibrary ?? {}` and `snapshot.library ?? {}`. Typechecking must expose
missed producers. Inspect test fixtures too, but do not weaken production types
for test convenience or blanket-cast missing fields.

For merged edits, retain the first before-state and final after-state. Capture
only definitions reachable from the node states an entry can restore, including
inactive variants. Reuse unchanged captures within an entry/merged edit as now.
Do not copy the whole library per command, deep-freeze every snapshot in the
hot editing path, or introduce a global cache/retention policy.

### 2C. Keep the distinct multi-graph restoration contracts

Reuse the existing `prepareNodeLibraryGraph` primitive. Keep the edit command's
and Graph Builder's graph-set loops and publication owners separate. The former
prepares related graphs before restoring the active graph; `historyGraphSnapshots`
in the latter places the active graph first. Their graph metadata, current-state
inputs and UI restoration also differ. Sharing a loop is not worth changing
those contracts in a behavior-preserving refactor.

Characterize the exact nodes, connections and recovery supplied for active and
related graphs before moving code. Retain their source and order; do not replace
them with a single reconstructed full-project snapshot. If characterization
exposes incorrect behavior, report it as a separate bug with a reproduction.

Keep graph input/output renames, graph existence changes, selection, editor
state and history merging with their current owners. Preserve the meaning of
`undefined` versus an empty recovery map and an absent `persistedGraph`: they
can mean reuse current recovery or remove a graph, not an empty graph. A later
preparation failure must leave earlier results unpublished. Keep registry reads
at the existing restoration boundary and do not add asynchronous work.

### 2D. Validate failure and retry contracts

Use maintained command tests and `features/graphBuilder/editorGateway.test.ts`
to cover:

- Undo and Redo after a source disappears, and after a newer valid source exists.
- Inactive variant references and a malformed conflicting current definition.
- Missing plugin on first apply, Undo and Redo; unchanged graph, recovery,
  selection and both stacks on failure; retry succeeds when the plugin returns.
- An unrelated plugin exception retains its original identity/cause and does
  not get presented as a missing-plugin error.
- Active and related graphs, with a later preparation failure and no partial
  commit; graph-port rename and merged-edit behavior remain unchanged.
- Absent/restored graphs, an unset main graph, and absent versus explicitly
  empty recovery snapshots; preserve the complete Graph Builder UI snapshot.
- Recovery ownership when nodes disappear or reappear, and wires adjoining an
  otherwise unchanged linked node.

Keep helper tests for capture/definition rules, state tests for atomicity and
command tests for stack/merge behavior. Do not repeat the full matrix in each
layer. No snapshot migration or mass clearing of command history is expected.

Exit: all relevant entry producers supply required captures, the domain module
has no state dependencies, and both restoration owners use the same tested
per-graph preparation without changing their orchestration.

## Stage 3: verify transfer compatibility, without a mandatory extraction

After Stages 1 and 2 pass, verify the existing policies in
`graphClipboardActions.ts`, `usePasteNodes.ts` and the library operations:

| Path                     | Existing behavior to retain                                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same-project node paste  | Validate current definitions; preserve shared links.                                                                                                                      |
| Cross-project node paste | Materialize using the copied definitions; do not import them as shared library sources.                                                                                   |
| Graph/folder paste       | Validate captured definitions first, retain valid same-project definitions, import/remap others without overwriting collisions; preserve local graph-reference remapping. |
| Paste into the library   | Filter unsupported source types, including linked instances; retain skipped-node counts and positions.                                                                    |
| History                  | Capture tolerantly so damaged nodes can be deleted/repaired; restore only under the existing safety rules.                                                                |

These are deliberate differences, not duplicate implementations of one policy.
Keep the existing owners and Core helpers. Preserve copied-data immutability,
inactive variants, source-project identity checks, Cut's exact successful-capture
requirement and delayed confirmation safeguards. Do not introduce a transfer
mode enum, shared policy engine or another wrapper module to complete this plan.
Retain exactly which node states each existing check examines; do not substitute
whole-project or all-variant validation for a graph-node check during extraction.

Exit: the existing transfer regressions pass and ownership is documented. Record
any separately demonstrated duplication as follow-up work; do not expand this
refactor based only on similar-looking loops.

## Validation and performance gates

Run checks incrementally against the stage that changed. Do not rerun expensive
unaffected qualification simply because files moved.

| Gate                 | Scope and evidence                                                                                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operation contracts  | Extend `state/nodeLibrary.test.ts` and `domain/nodeLibrary/nodePrefabs.test.ts`; use a new operation test file only for genuinely separate pure rules.                                                                                                                      |
| History contracts    | `nodeLibraryHistory.test.ts`, connection-recovery suites, edit/merge/input-output rename tests, `editNodeWithConnectionsCommand.test.ts` and `editorGateway.test.ts`.                                                                                                       |
| Transfer contracts   | `nodePrefabClipboard.test.ts`, `graphClipboardActions.test.ts`, `nodeClipboardHotkeys.test.tsx` and affected command tests.                                                                                                                                                 |
| UI acceptance        | Existing `node-library-references.spec.ts` and `graph-cross-project-clipboard.spec.ts`; extend the existing journey only for uncovered interaction behavior. Keep timeouts and fixture cleanup.                                                                             |
| Build and selection  | App typecheck/build, relevant lint/import boundaries, test style, maintained App CI selection, doc links and whitespace. New tests must actually be selected by CI.                                                                                                         |
| Authoring efficiency | Compare the same bounded create/edit/Undo workload before/after, checking response time and retained capture size. Preserve one capture per required definition and unchanged-capture reuse. Introduce no full-project clone per keystroke or extra library scan per graph. |
| Endpoint isolation   | Review the final dependency/call-path diff: no new validation, capture or reconciliation in endpoint execution, no server-side App imports and no changes to execution modules or their runtime dependencies.                                                               |

Representative commands from the repository root:

```powershell
# Use the repository's compatible Node and pinned Yarn.
# Build Core first when the fixed baseline's compiled exports are not current.
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet2-core run build:esm
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app run test:files src/state/nodeLibrary.test.ts src/domain/nodeLibrary/nodePrefabs.test.ts src/domain/nodeLibrary/nodeLibraryHistory.test.ts src/domain/nodeLibrary/nodePrefabConnectionRecovery.test.ts src/domain/nodeLibrary/nodePrefabClipboard.test.ts src/domain/graphEditing/graphClipboardActions.test.ts src/hooks/nodeClipboardHotkeys.test.tsx
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app run test:files src/commands/editNodeCommandMerge.test.ts src/commands/editNodeCommandRecovery.test.ts src/commands/editNodeCommandGraphInputRename.test.ts src/commands/editNodeCommandGraphOutputRename.test.ts src/commands/editNodeWithConnectionsCommand.test.ts src/domain/graphEditing/editNodeConnectionRecovery.test.ts src/features/graphBuilder/editorGateway.test.ts
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app exec tsc --noEmit
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app run build

$env:PLAYWRIGHT_HEADLESS='1'
$env:PLAYWRIGHT_SLOW_MO='0'
# Set PLAYWRIGHT_BASE_URL if the verified local app is not at the runner default.
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe node-library-references.spec.ts graph-cross-project-clipboard.spec.ts --workers=1

node scripts/checks/check-test-style.mjs
node scripts/checks/check-editor-boundaries.mjs
node scripts/ci/run-app-tests.mjs --check
node scripts/checks/check-doc-links.mjs
git diff --check
```

Resolve new/changed tests through `scripts/ci/run-app-tests.mjs` and its maintained
selection. Inspect a browser failure's `artifacts/playwright/` evidence before
retrying; do not raise timeouts to qualify an extraction. Serialize build/test
processes if they compete for local memory. Do not run a Kubernetes rehearsal
for this App refactor.

Reuse the current connection-recovery tests when moving those helpers; update imports
or add only a missing contract case, not a second copy of the suite. The existing
editor-boundary script does not specifically enforce the new library module
boundary. Review the affected modules' transitive imports as well, rather than
claiming that this script alone proves their independence.

Keep the authoring comparison to one short paired study with an existing fixed
fixture, after correctness passes. Check mixed source edits, shared definitions
and a merged-edit/Undo sequence; include retained capture reuse and original
snapshot immutability. Set a short run budget, record noisy results honestly and
investigate only evidence of added work. Do not turn this into a new benchmark
framework or repeatedly increase the sample size to chase a passing timing.

Production endpoint protection is primarily structural: this work belongs to
App authoring modules. Keep Core runtime/resolver behavior, API routes, managed
save enforcement, schemas, worker settings, deployment guards and timeouts
unchanged. Moving App code must not add work to published or latest execution.
Check dependency/build boundaries, not just directory names. A source-text
assertion is not a substitute for that review.

If implementation unexpectedly needs a shared Core/runtime or server change,
stop and separate it from this extraction. Reassess affected tests and run a
bounded baseline/candidate endpoint check only for that expanded scope. Do not
restart the previous expensive load campaign. Local authoring measurements and
old endpoint receipts are not fresh production performance evidence.

## Completion and handoff

- [x] Record the fixed-tree baseline and pass missing characterization cases.
- [x] Route all supported library writes through explicit operations.
- [x] Remove the arbitrary callback API after its final caller migrates.
- [x] Make restoration preparation independent of state/command-stack modules.
- [x] Move recovery helpers without duplicating them or forcing unrelated callers to migrate.
- [x] Require captures for every new entry that can restore library selections.
- [x] Preserve both graph-set owners' preparation order, atomicity and retry behavior.
- [x] Keep source operations out of command history and preserve static-data timing.
- [x] Verify existing transfer policies without a forced extraction.
- [x] Pass focused tests, App build/typecheck, required headless journeys and CI selection checks.
- [x] Verify authoring allocation/latency behavior and unchanged endpoint boundaries.
- [x] Update `development.md`, `APP-ARCHITECTURE.md` and this plan with final owners, commands, results and remaining limits.

### Implementation and validation record

`applyNodeLibraryOperationState` now accepts the six supported requests; the
arbitrary updater is removed. `nodeLibraryOperations.ts` owns the source rules
and preparation. The view keeps selection, keyboard and notification behavior.
Mixed-deletion failures return their blocked-use information and original error
so the view can show the same warning and propagate that error without any
partial commit. The all-graph reconciliation pass remains intact.

The history domain module no longer imports state, React/Jotai or command-stack
types. Recovery helpers were moved without changing their implementations, and
their former module retains compatibility exports. History's state adapter still
reads the live registry. Complete edit and Graph Builder snapshots require
captures; both the edit builder and Graph Builder's post-commit builder have
separate intermediate types, rather than fabricated empty captures. Graph-set
ordering, transfer policies and static-data persistence were not changed.

Validation:

- Sixteen baseline tests passed before the extraction, including the new
  no-partial-commit and unchanged-history/absent-graph cases.
- The final focused run passed 154 tests across library state, capture, ports,
  clipboard, node actions, command merging, graph-port renames and Graph Builder.
  The 11 state tests passed again after tightening fixture identity and history
  data. No test was skipped or a timeout increased.
- App typechecking, the complete App production build and focused ESLint passed.
  The build still reports existing artifact-tree tsconfig and third-party
  annotation warnings; these were not hidden or treated as failures.
- Both required headless journeys passed: `graph-cross-project-clipboard.spec.ts`
  and `node-library-references.spec.ts`. The latter now exercises source-menu
  duplication/deletion and Alt-drag as well as reference navigation, viewport
  restoration and missing-definition Undo. Its first added drag aimed at a
  node portion clipped by the sidebar; the corrected test uses the fully visible
  source. Production code and timeouts were unchanged for that correction.
- The matching installed Playwright 1.62.1 / Chromium 1234 was selected with
  `PLAYWRIGHT_EXECUTABLE_PATH` after the runner's redundant install step waited.
  No browser dependency or runner policy changed.
- Formatting, documentation links, whitespace, test-style and editor-boundary
  checks passed. App CI discovery reports 385 selected files; this is a discovery
  check, not a claim that all 385 suites were run locally.

The bounded comparison used the original `state/nodeLibrary.ts` from HEAD and
the new writer in the same process, alternating their order. Both performed the
actual source-replacement operation on identical three-graph fixtures with 120
instances sharing 20 definitions. After warmup, 40 samples per implementation
gave baseline/candidate medians of 44.13/43.89 ms and p95 of 57.81/57.41 ms. Final
projects were identical, and unchanged captures reused their existing objects.
Per-pair variation remained material (median delta +0.90 ms, p95 +6.07 ms); this
is a local authoring comparison, not a speedup claim or an endpoint benchmark.
The first, unpaired probe used a narrower baseline field mutation and is
superseded; its numbers must not be used for qualification.

SHA-256 comparisons confirm 1,124 protected Core/API/server-executor source
files are unchanged from the task's starting tree. The Node runtime and desktop
executor packages also have no changes against HEAD. No new endpoint validation,
storage read, worker setting, schema or deployment setting was introduced.
There was no production rollout or new hosted performance measurement.

Evidence is Git-ignored under `artifacts/node-library-ownership/`: `baseline.json`,
`focused-final.log`, `state-final.log`, `typecheck.log`, `build.log`, `lint.log`,
`paired-timings.json`, `browser.log` and `browser-library.log`. Temporary paired
probe modules and the isolated UI server were removed/stopped after validation.

### Post-implementation review

The review removed one unnecessary repeated operation: bulk deletion rebuilt
the complete project-reference index for every selected library source. It now
builds the same index once, lazily on the first recognized source, and reuses it
only within that synchronous action. Reference/variant ordering, duplicate
selection behavior, partial deletion and the live-graph override stay unchanged.
Unknown/empty selections still do not scan the graph set. This is not a retained
cache and needs no new invalidation mechanism.

The failure regression now checks exception identity explicitly; deep equality
alone could accept a reconstructed Error. A Graph Builder regression verifies
that changes requested in a related graph retain isolated active graph, selection
and output snapshots while sharing unchanged library captures. It also protects
the existing contract that normal preparation includes the active graph in the
commit. The compatibility path that can omit that graph remains unchanged;
the review did not replace its restoration ordering or publication behavior.

Review validation passed 37 focused tests, a final 11-test library-state check,
App typechecking, focused ESLint, and the headless `node-library-references.spec.ts`
journey. Formatting, documentation, test-style and CI discovery checks passed.
The protected source comparison still reports 1,124 unchanged files, and the
runtime/executor packages remain unchanged. No endpoint work or deployment
setting changed. Review receipts use the `review-*` prefix in the same ignored
artifact directory.

### Completion audit

All implementation stages above are complete. The final audit found a browser
coverage gap: source creation, paste and editing had not all been exercised in
the qualification journeys. No further application changes were needed.

The existing `node-library-references.spec.ts` journey now also creates a source
through the palette and pastes a mixed selection. It checks that the ordinary
node becomes a source, the linked instance is skipped with the existing warning,
and temporary sources can be deleted. Duplicate, Alt-drag, blocked deletion,
reference navigation, viewport recovery and history restoration still pass in
the same journey. Dismiss asserted notifications before later pointer tests,
and run creation after viewport checks because opening its editor can recenter
the canvas. The expanded journey passed in 21.0 seconds; its receipt is
`completion-verified.log` with browser artifacts under `completion-verified/`.

Both existing Object and Code source-editing cases in
`node-editor-ownership.spec.ts` passed. They cover switching sources and cloned
projects and verify saved contents, so no duplicate editing test was added.
Their passing results are in `completion-browser.log`; that earlier combined
run also records a failed draft of the new library journey and must not be
reported as an entirely passing run. Its fixture assumptions were corrected
before the final passing journey. Timeouts and production code were unchanged.
The browser file is outside the root ESLint TypeScript project selection, so a
direct root ESLint invocation cannot lint it. The configured browser runner and
both test-style guards passed; the earlier focused App lint remains applicable.

The final protected-source comparison again found all 1,124 Core/API/executor
files unchanged from the refactor baseline. Node runtime and desktop executor
packages also remain unchanged against HEAD. No runtime qualification or
production rollout was added by this completion audit.

### Adjacent clipboard guard correction

The follow-up review reproduced a separate interaction bug: Ctrl+V on a focused
dialog button added a library source behind that dialog. The graph clipboard
handler already checked foreground input ownership, but the library's separate
paste listener checked only text inputs and its source editor.

The existing DOM admission checks now live in `utils/editorInputLock.ts` and
are shared by both handlers. The library also reads live overlay state before
accepting a paste. Consumed events, IME composition, text/dialog controls and
host input locks retain control of their shortcuts. Source operations,
reconciliation, command history and execution paths are unchanged.

The expanded browser journey fails before the fix and passes afterward: a
native modal button neither consumes the shortcut nor adds a source, while
normal paste still creates the supported source and reports skipped nodes.
Both this journey and cross-project graph clipboard passed. The existing
clipboard, library-state and history tests passed all 51 cases, including
dialog/overlay/inert guards, failed restoration and atomic reconciliation.
App typechecking, package-scoped ESLint, documentation links and test-style
checks passed. The protected-source audit still reports 1,124 unchanged files.
Evidence is recorded in `adjacent-before.log`, `adjacent-after.log`,
`adjacent-tests.log`, `adjacent-typecheck.log` and `adjacent-app-lint.log` under
the same ignored artifact directory.

### Canvas deletion shortcut correction

A further browser check reproduced the analogous destructive case: Delete on
a focused dialog button removed the selected unused library source behind the
dialog. This used `useGlobalHotkey`, whose focus check was independent of the
clipboard handler and only checked text inputs.

The shared predicate is now named `isEditorShortcutEventBlocked`. It also gates
`useGlobalHotkey`, which reads overlay ownership at event time. The existing
text-input option is preserved; dialogs, host locks, composition and previously
consumed events always block the shortcut. This covers canvas Delete/Space and
component-builder deletion without changing node mutations or history rules.

The library browser regression checks that modal Delete leaves its selected
source in place. The existing component-controller test now verifies dialog,
inert, overlay, composition and consumed-event rejection, then ordinary deletion
after release. No separate copy of the controller fixture was introduced. The
focused clipboard, component-controller and library-state run passed 48 tests.
Both headless browser journeys, App typechecking, package-scoped ESLint,
documentation and test-style checks passed. The protected-source comparison
still reports all 1,124 files unchanged; runtime/executor packages are also
unchanged. Evidence is in `shortcut-before.log`, `shortcut-tests.log`,
`shortcut-after.log`, `shortcut-typecheck.log` and `shortcut-lint.log` under the
same ignored artifact directory.

### Test-suite review

The clipboard suite now uses four fewer mounted fixtures: text/IME, native
dialog, unfocused modal and inert-lock checks share one admission test, and
parked-wire recovery is folded into the complete Delete/Undo/Redo journey.
The latter explicitly verifies that the deleted link exists after restoration,
its definition is valid, and its parked wires survive both Undo passes. A
successful command after the guards clear still verifies that input is released.

The component-controller fixture restores exact prior global descriptors and
the React act-environment flag, even if unmount throws. The browser journey's
title now describes its source actions, navigation, focus and history coverage.
These are test/documentation changes only. Distinct pure reference-policy,
transaction, history, save-validation and browser checks were retained because
they exercise different owners; no new test framework or timing threshold was
introduced.

Validation passed 117 App tests, five focused Core tests, six save-validation
tests and four headless browser journeys. The consolidated clipboard suite and
controller were also rerun after their final assertion/cleanup edits. Receipts
are under `artifacts/node-library-ownership/test-review/`. Four fewer fixture
mounts is a structural reduction, not a measured CI wall-time claim.
App typechecking, focused ESLint, documentation links and both test-style
guards passed. Protected runtime sources remain unchanged.

### Final review and handoff

The full pending diff includes the preceding integrity fixes and the separate
Project connections warning changes. The final comparison against
`b92f5ebbc90cea64b85b7ebe45e17f71350fbe16` found no new blocking regression.
The fresh App production build passed in 51.20 seconds; 12 Project connections
tests also passed. Receipts are `current-assessment-build.log` and
`current-assessment-connections.log` in the same ignored artifact directory.
The build retains existing artifact-tree configuration and bundling warnings.

Commit preparation also refreshed the single stale Subgraph description in
`graph-builder-node-help.generated.json` from the already updated node-reference
documentation; generated node specifications did not change. The full repository
style gate, including import/file-tree boundaries and generated assets, passed
after that correction. The CLI build passed. Receipts use the `commit-*` prefix
in the same ignored artifact directory.

The final browser gate passed the bundle-map/recovery, cross-project clipboard
and library-action cases. Save rejection now waits for committed tabs, so an
opening tab cannot satisfy its cross-tab preservation assertion. Both save-error
cases and the immutable-generation identity case passed against the source-owned
generation server with a fresh tunnel-mode build. Plain Vite and a production
build do not enable development notifications; their initial fixture failures
are retained separately, not reported as application failures or passing runs.
The production web build, post-style App/API type checks, and CLI build passed.
Receipts are `commit-browser.log`, `commit-save-final.log`, `commit-web-build.log`
and the corresponding `commit-*-types.log` / `commit-cli-build.log` files.

The original cause of the damaged user files remains unproven. Existing damaged
files still require repair; compatibility imports do not manufacture missing
definitions. Published web apps and uncaptured legacy endpoints can still use
live Saved latest dependencies, as documented in the separate deferred capture
plan. This batch does not claim to close that gap or establish fresh hosted
performance. Hosted CI and production rollout remain separate release steps.

Keep each stage independently reviewable. A stage is complete only when its
behavior and failure gates pass, not when files are shorter. Record any newly
discovered bug separately with a reproduction; do not hide changed behavior
inside the refactor. Read the local recurrence checklist before any later
requested commit/push. Do not commit private evidence, credentials or user
project changes.
