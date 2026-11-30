# Node Library integrity fixes

Status: implemented and locally qualified; tests reviewed 1 December 2026. Completed gates and
measurement limits are recorded below. Rechecked against the current command,
clipboard, resolver and managed-save owners. Based on the
[reproduced integrity audit](node-library-integrity-audit.md).
The unavailable-plugin error path found in the comparative review is now handled
through the same atomic rejection boundary; see the correction below.

The separate [ownership refactor plan](node-library-ownership-refactor-plan.md)
builds on this fixed baseline. Its explicit operations and stronger history
contracts are implemented; their separate local qualification record does not
change the historical integrity-fix results below.

## Goal and boundaries

Fix failed Cut deleting its input, history restoring links without definitions,
usage checks missing variants, and ordinary hosted saves accepting newly broken
library links. Preserve valid project behavior, existing repair workflows,
workspace ownership, historical data and production execution performance.

The work belongs to authoring commands and managed project saving. Do not add
library checks to GraphProcessor, published endpoint requests, web-app execution,
recording playback or ordinary project reads. Do not make the general serializer
or deserializer reject historical damaged files: inspection, raw backup and repair
must remain possible. Do not enable the separately deferred cross-project
publication/dependency enforcement project.

Keep the Project connections UI changes separate from the library fixes. Do not
modify or repair the user's projects as part of implementation. The original loss mechanism is
unproven; do not describe fixing these reproduced bugs as recovering those files.

## Decisions to preserve

1. Library references include current node data and every saved variant, in all
   graphs, including disabled nodes and graphs not reachable from Main Graph.
   This is local definition integrity, not an execution-reachability calculation.
2. A graph/node counts once per referenced definition, even if several variants
   select it. Different definitions on the same node each retain their usage.
3. Failed or empty copying leaves the old clipboard and graph unchanged. Cut
   deletes only the exact nodes successfully captured for that operation.
4. History may restore an exact captured definition only when it is absent.
   A present valid definition remains authoritative, including newer edits.
   Never silently overwrite a conflicting or malformed current definition.
5. A new save target must have no unresolved library links. An existing target
   may retain or reduce its pre-existing issues, but may not introduce new ones.
6. Server comparison uses the current target's stored draft, never a baseline
   supplied by the client or a different source project named in Save As.
7. Missing definitions are not guessed, reconstructed from node titles, loaded
   from unrelated projects, or silently replaced with ordinary nodes.

Reassessment corrections: include whole-node resize history and related-graph
snapshots; distinguish tolerant history capture from strict clipboard capture;
prepare rejection without bypassing save conflicts or receipt replay; keep
performance qualification short and confined to affected paths.

## Owners

| Concern                                 | Implemented owner                                                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Link identity and definition validity   | `packages/core/src/model/NodePrefabResolver.ts`                                                                                        |
| Shared authoring inspection             | `packages/core/src/model/NodePrefabReferences.ts`, exported through `src/projectReferences.ts` and the Core public entrypoint          |
| Library usage and delete eligibility    | `packages/app/src/domain/nodeLibrary/nodePrefabs.ts` and `nodeLibraryOperations.ts`; the component presents the result                 |
| Copy and Cut                            | `packages/app/src/hooks/useCopyNodes.ts`, `hooks/useCopyNodesHotkeys.ts`                                                               |
| Delayed Cut confirmation                | `packages/app/src/commands/deleteNodeCommand.ts`, `state/ui.ts`, `components/DeleteGraphInputConfirmModal.tsx`                         |
| Shared history preparation              | `packages/app/src/domain/nodeLibrary/nodeLibraryHistory.ts`; the state adapter supplies the live registry and publishes prepared state |
| Command/history execution               | `packages/app/src/commands/Command.ts` and the affected individual command files                                                       |
| Whole-graph history                     | `packages/app/src/features/graphBuilder/editorGateway.ts`                                                                              |
| Hosted save enforcement                 | `packages/studio-server-api/src/routes/workflows/managed/node-library-save-validation.ts`, called by `revisions.ts`                    |
| HTTP error presentation / unsaved state | Existing hosted save provider and `packages/app/src/hooks/useWorkspaceTransitions.ts`                                                  |

Do not introduce a new global registry, database table, background repair queue,
storage mode, history framework or per-request execution service.

## 1. Establish behavior checks before changing production code

Promote the audit's isolated probes into maintained tests, using their existing
fixtures rather than copying the temporary harness into the application.

- `hooks/nodeClipboardHotkeys.test.tsx`: failed keyboard/native Cut preserves
  nodes, wires, selection, undo history and the previous clipboard.
- `domain/nodeLibrary/nodePrefabs.test.ts`: an alternate definition has a usage
  even when the current variant selects another definition.
- A focused history test using the existing JSDOM/Jotai command harness: delete
  link, remove the unused definition, return to the graph, Undo. Assert both the
  restored definition and successful link resolution, not merely node count.
- Existing command tests should also characterize merged edits and whole-node
  resize Undo; both can restore more than the currently edited field.
- Managed save tests: a valid stored target cannot accept a new missing or
  invalid library link. An existing damaged target can be repaired incrementally.

Run the new tests against the current production code and retain the expected
failure evidence. Tests must fail at the intended integrity assertion, not on
fixture initialization, imports or missing storage.

## 2. Share a small, pure reference inspection rule

Reuse `inspectNodePrefabInstance`; do not create a second definition validator.
Add a helper that enumerates a linked node's current selection and variants and
returns their definition IDs and locations. A project inspector can use it to
collect missing-ID, missing-definition and invalid-definition issues.

- Traverse only project structures. Do not evaluate Code, load plugins, resolve
  other projects, inspect provider configuration or traverse arbitrary node data.
- Include variant identity in diagnostic locations. Use graph/node IDs for
  comparison; names and titles are display text and must not affect eligibility.
- Handle repeated or malformed variant entries deterministically. Do not throw
  merely while building the library's usage list or silently declare an
  unreadable selection valid. This is not a new general project-schema validator.
- Keep usage deduplication separate from issue locations: one usage badge entry
  per graph/node/definition, with enough locations for a useful validation error.
- Validate every reference. A display cap must not turn truncated inspection
  into a successful integrity result. Bound error text, not correctness.
- Keep this helper out of runtime resolution. Do not broaden the existing
  `assertGraphLibraryDefinitions` or resolver semantics for every caller as a
  shortcut. The authoring inspector explicitly opts into checking variants;
  runtime, publication reachability and cache keys remain unchanged.

Use the same enumeration in the usage owner and existing clipboard definition
capture where practical. Keep enumeration, existing definition validation and
caller-specific acceptance separate. Preserve clipboard snapshot and ID-remapping
semantics; do not turn clipboard failure handling into a history repair policy.

## 3. Make Cut conditional on successful capture

Change `useCopyNodes` to return an explicit successful capture result, including
the captured node IDs, or no result for empty/failed copying. Continue to show the
existing error notification and retain the old clipboard on failure.

`useCopyNodesHotkeys` must call deletion only for the returned IDs. It must not
reread a different selection or treat the existence of an older clipboard as
success. Review the context-menu Copy caller for return-type compatibility.

Preserve native/keyboard event ownership, IME handling, focused inputs, modal and
inert locks, hovered-node restrictions, and the graph-input deletion confirmation.
If confirmation is delayed, keep its existing project/graph/binding checks and
carry the successful Cut's exact captured selection through the confirmation.
Recheck that those nodes still match the capture before deleting; cancel with a
clear notification if they were edited or replaced. A changed live selection must
not add nodes to the deletion. If the captured clipboard has been replaced, cancel
the pending Cut instead of deleting without its copy. Cancelling confirmation
performs no deletion and leaves the clipboard unchanged.
Do not silently disable graph-input confirmation to make Cut appear atomic.
If deletion needs an exact-selection option, add that option independently of
confirmation bypass: the current delete helper normally merges the live selection.

Regression cases:

- Missing and malformed definitions, including a broken inactive variant.
- Existing clipboard remains byte-for-byte equivalent after failed capture.
- No selection, stale selected IDs, and mixed valid/invalid selected nodes.
- Successful multi-node Cut captures exactly its deleted set and relevant wires.
- Delayed confirmation after selection changes, node edits and workspace
  replacement; keyboard/native events do not apply one Cut twice.

## 4. Count variants in deletion protection and reference badges

Update `getNodePrefabUsages` to consume the shared selection helper. Keep its
existing live-graph override so unsaved edits replace the saved graph snapshot.
`deletePrefabSources` must still obtain current project/live-graph state at action
time; do not replace its ownership and read-only checks with render-time data.

Test current/alternate IDs, repeated selection of one ID, disabled instances,
multiple graphs, live overrides, malformed variants, and removing the last actual
usage. The browser must show the corrected count and refuse deletion of a
definition referenced only by a variant.

## 5. Preserve library requirements in node-restoring history

Capture only the valid definitions needed by the nodes a command can restore.
Capture them when each before/after state is recorded, before later library
edits. Deduplicate within an entry and reuse an existing immutable capture when
available. Do not snapshot the whole project or library on each editor action.

History capture must tolerate an already damaged project: retain available valid
definitions and note unresolved selections, without making Delete throw. The
strict clipboard capture rejects such content and cannot be reused unchanged.
Do not block a title/layout edit or its Undo just because the same unresolved
selection already exists in the live node. Protection applies when a transition
reintroduces or changes a library selection; it is not a whole-project validity
gate on every command.

The shared preparation helper should calculate the missing definitions and the
resulting node/graph state before any state write. Existing valid definitions win.
Invalid restoration must fail before changing nodes, wires, library, selection
or history-stack position, with an actionable error. Compute all fallible
validation and connection reconciliation before publishing the prepared state.
In merged edits this includes checking before removing the earlier history entry.
Handle rejection once at the existing command/Undo/Redo boundary; do not add a
new rollback framework for partially applied commands.
When a retained current definition has different ports, reconcile restored wires
through the existing recoverable-connection owner. Do not force obsolete ports
or permanently discard recoverable wires.

Apply it to the complete set of commands capable of reintroducing linked nodes:

| Owner                                                     | Restoration to protect                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `deleteNodeCommand.ts`                                    | Undo of removed nodes                                                                       |
| `addNodeCommand.ts`                                       | Redo of an added linked node                                                                |
| `pasteNodesCommand.ts`                                    | Redo of pasted linked nodes                                                                 |
| `duplicateNodeCommand.ts`, `duplicateNodesCommand.ts`     | Redo of duplicates                                                                          |
| `editNodeCommand.ts`, `editNodeWithConnectionsCommand.ts` | Undo/Redo restoring a linked type or selection, including Detach from library               |
| `resizeNodesCommand.ts`                                   | Undo currently replaces whole nodes from `previousNode`, including their library selections |
| `features/graphBuilder/editorGateway.ts`                  | Before/after snapshots of the active graph and all affected related graphs                  |

The current move, width, Data Bus ordering and connection-only commands update
existing nodes or wires without restoring library selections; they need no
definition capture. Profile extraction restores concrete supported source types,
not linked nodes. Recheck this bounded inventory while implementing; add another
owner only if its actual transition can restore a library selection. Resize is
not a width-only command in the current code. Preserve its behavior and capture
only the linked definitions it needs, once per committed resize, not per pointer
movement.

Preserve merged-edit semantics: the first state owns Undo requirements and the
last state owns Redo requirements. Preserve graph/project scoping, read-only
rejection, connection recovery, selection and unrelated command histories.
Do not clear all history or block library deletion indefinitely because an old
history entry contains a reference.

Deleting an already broken link must remain possible. If no valid definition
was available to capture, an unsafe restoration must fail clearly rather than
invent one. Historical captures are local Undo data, not a library backup service.

Regression cases:

- The exact delete-link/delete-definition/Undo sequence, then Redo and Undo again.
- Paste/duplicate/add, Undo, remove the unused definition, then Redo.
- Detach, remove the unused definition, then Undo detachment.
- Whole-graph history restoring a linked node.
- A newer valid definition is retained, even when different from the capture;
  a present malformed definition fails without partial state or a consumed entry.
- Merged edits retain the first Undo capture and final Redo capture; rejection
  does not remove the prior entry. Resize and related-graph snapshots are covered.
- Definitions shared by restored nodes/variants are restored once.
- Deleting an originally broken node still works; unsafe reinsertion fails, while
  Undo of an unrelated edit to a still-present broken node remains possible.
- Switched/closed/replaced projects and stale callbacks retain their ownership fences.

## 6. Enforce local library integrity at the hosted save owner

Use a pure issue comparison in managed `saveHostedProject`, covering ordinary
in-place saves and Save As through the same owner. Keep the shared serializer
and project loading tolerant; do not make raw backup, download, playback or
historical inspection depend on the new authoring rule.

| Stored target and submitted content                                        | Decision                                                                               |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| New target, all references valid                                           | Accept                                                                                 |
| New target, unresolved current or variant link                             | Reject with HTTP 400 and bounded graph/node/definition details                         |
| Existing healthy target, new missing/invalid link                          | Reject                                                                                 |
| Existing damaged target, same unresolved links and unrelated edits         | Accept                                                                                 |
| Existing damaged target, some/all issues repaired or removed               | Accept                                                                                 |
| Existing damaged target, a new broken link or changed unresolved selection | Reject                                                                                 |
| Stale/replaced target or changed draft during preparation                  | Preserve the existing conflict response; do not use its stale baseline                 |
| Previously committed structural operation                                  | Return the existing receipt before new validation, including older admitted operations |

Compare issue identities as a multiset using graph/node/selection identity,
selected definition ID and issue kind. Distinguish current data from variants.
Use variant IDs rather than array order. Duplicate IDs share a selection identity;
missing IDs share the unnamed identity. Retain occurrence locations for diagnostics
and issue counts for validation. Removing or reordering a damaged variant must not
make another existing issue appear new; adding a damaged duplicate must fail.
Renaming titles/graphs cannot create an issue.
Changing a variant ID is a new selection location. Duplicating a broken node or
moving it to another graph is also not an exemption; repair that link before
saving the new location. Test these rules directly instead of inventing a
severity ordering among the existing issue codes.
Unused definitions do not block saving merely because no graph uses them.
Validate local linked-definition integrity, not external providers or target
projects that might be temporarily unavailable.

Save As is checked against its actual target. A new target does not inherit a
repair exemption from another project just because the submitted ID belonged
to that source. Do not add a client-provided exemption or force-save switch.

Implementation constraints:

- Inspect the proposed project already parsed for save preparation. A healthy
  proposal needs no baseline integrity scan. Avoid another full serialization,
  deep clone or parse solely for validation.
- When comparison is necessary, use the already loaded current-draft payload.
  Reuse operation-local parsing where possible; add no project-tree scan or
  external project lookup and no new database query for a healthy save.
- Do CPU inspection outside row/topology locks. At the current commit boundary,
  retain all identity, revision, ancestor and receipt checks. Apply the prepared
  validation decision only to the exact baseline that was checked. Prepare a
  decision, not an early HTTP rejection: existing conflict checks and a concurrent
  winner's committed receipt must still take precedence. Enforce rejection before
  either revision-pointer branch, including reuse of a published revision.
- Preserve existing conflict/authorization precedence, operation digests,
  lock order and prepared-object lifecycle. A missing/unreadable stored baseline
  retains the existing storage failure; it is not an empty project or an exemption.
  No automatic retry after uncertain COMMIT, changed identity or rejected integrity.
- Reject before committing any pointer, receipt or tree-change notification.
  Retain normal prepared-object cleanup and uncertain-transaction fencing.
- Keep error formatting compatible with current save notifications. The shared
  editor must preserve edits/dirty state and report the failure against the
  originating document, including after switching tabs; it must not treat a
  rejected save as a clean checkpoint or dirty/replace the newly selected project.

This closes the normal hosted-save gap. Inventory other authoring writers during
implementation and document their existing behavior; do not silently broaden
this change into universal revision validation or block raw legacy restoration.

Managed regression cases must use real PostgreSQL/MinIO for the final boundary:
valid save, new target rejection, incremental repair, bad variant, missing/invalid
definition, same issue count with a different broken target, repeated issue
locations, concurrent draft update, rename-only rebase, published-revision reuse,
lost acknowledgement, a receipt committed during preparation, and no committed
mutation/notification on rejection. Use the existing managed fixture and extend
its maintained save tests rather than another service.

## 7. Validation and performance gates

Run incrementally; repeat unchanged gates only after a relevant change or failure.

1. Core helper tests plus `test/model/NodePrefabResolver.test.ts`; preserve runtime
   output, missing-source behavior and definition/instance identity semantics.
2. App usage, library-state, graph clipboard and keyboard clipboard suites, plus
   maintained command-history regressions. Test both acceptance and no-partial-
   mutation paths. Keep ordinary history memory proportional to changed content.
3. API save tests and managed PostgreSQL/MinIO regressions. Retain publication and
   captured-release checks proving healthy endpoint/recording behavior is unchanged.
4. Required headless browser checks: extend `node-library-references.spec.ts` and
   `graph-cross-project-clipboard.spec.ts`; add the failed-Cut/Undo/save cases to
   the smallest suitable existing journeys. Prove actual hosted rejection/repair
   in managed integration tests and visible dirty-state/tab behavior in the
   browser; do not create another managed stack for every UI permutation.
5. Core/API builds, App typecheck, import/test-style/format/documentation checks,
   and actual CI selection. New test files must enter the maintained manifests.

Representative commands from the repository root, using the pinned Node/Yarn:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet2-core exec tsx --test test/model/NodePrefabResolver.test.ts
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app run test:files src/domain/nodeLibrary/nodePrefabs.test.ts src/state/nodeLibrary.test.ts src/domain/graphEditing/graphClipboardActions.test.ts src/hooks/nodeClipboardHotkeys.test.tsx
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/api-profile.test.ts src/tests/structural-receipts.test.ts
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:storage-managed
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:endpoint-releases-managed

$env:PLAYWRIGHT_HEADLESS='1'
$env:PLAYWRIGHT_SLOW_MO='0'
# Set PLAYWRIGHT_BASE_URL to the compatible verified web host.
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe node-library-references.spec.ts graph-cross-project-clipboard.spec.ts --workers=1

node .yarn/releases/yarn-4.17.1.cjs check:file-tree
node deploy/studio-server/scripts/run-api-tests.mjs --check
node scripts/checks/check-test-style.mjs
node scripts/checks/check-doc-links.mjs
git diff --check
```

Add the affected command, connection-recovery and graph-builder tests, plus new
maintained files, to the focused commands when implementing. Refresh Core exports
before consumers; do not run rebuilding style checks concurrently with consumers
of those exports. Keep current browser, request, startup and cleanup deadlines.

Production-speed acceptance:

- Execution and normal reference-overview paths invoke the new inspector zero
  times. Keep it in the save owner, never a common project-read/revision helper.
  Verify the call/import boundary and use an existing test seam for a zero-call
  assertion if available. Do not add production instrumentation or dependency
  injection solely to test the absence of a call.
- Existing warm captured-endpoint tests retain their artifact/database-read
  counts and cache behavior. No schema, pool, worker-count or admission changes.
- Measure the inspector and history capture on fixed small and large fixtures
  separately from end-to-end save I/O. Scan reference structure only; clone a
  required definition once per capture, not its large Code body once per instance.
  Check additional allocation and retained history size as well as elapsed time.
- Use one focused baseline/candidate endpoint check, idle and with the same
  bounded control-side save workload. Fix fixtures, warmup, request count, capacity
  and recording settings in advance. Use an isolated baseline checkout/output;
  do not reset or overwrite the pending work. Run in alternating order without
  overlapping builds or other benchmarks. Record p50/p95/p99, errors, sample counts
  and run-to-run variation. Limit this study to 20 minutes and one confirmation
  pair for a suspected regression; escalate a repeatable regression as a code
  issue instead of searching indefinitely for a passing timing run.
- Do not restart the old broad cloud benchmark campaign or present local timing
  as hosted evidence. If the focused comparison is noisy/inconclusive, say so;
  do not claim a passed performance gate or weaken an existing threshold. The
  earlier Code-isolation latency allowance is not a new allowance for this work.

## Completion and handoff

Implementation uses `NodePrefabReferences.ts` for authoring enumeration,
`nodeLibraryHistory.ts` for tolerant capture and prepared restoration, and
`managed/node-library-save-validation.ts` for the save-only comparison. The
general resolver/serializer, schema and endpoint execution owners are unchanged.

Initial evidence: all three App regression cases failed before the fixes;
the real PostgreSQL/MinIO save regression failed with “Missing expected rejection”.
After implementation:

| Gate                                                                         | Result                                                                                                             |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Core inspection and existing resolver tests                                  | 13 passed                                                                                                          |
| App library, clipboard, history, connection recovery and graph-builder tests | 140 passed in the combined test review                                                                             |
| API save policy, routing and structural receipts                             | 50 covered: six policy tests passed at completion; unchanged routing/receipt results retained                      |
| Managed PostgreSQL/MinIO storage smoke                                       | Passed, including endpoint execution, recording and cleanup                                                        |
| Managed endpoint releases and save-integrity cases                           | Passed, including legacy repair, new-target rejection, invalid variants, stale saves and published-revision reuse  |
| Headless browser                                                             | 3 passed: library usage/deletion/Undo/viewport recovery, cross-project clipboard, rejected save/repair across tabs |
| Core and API builds; App typecheck                                           | Passed                                                                                                             |
| App/API CI selection checks                                                  | 12 passed; new API test enrolled in the default manifest                                                           |
| File-tree/import, test-style, documentation links and whitespace             | Passed                                                                                                             |

The expanded browser case initially used an inappropriate keyboard path to
delete a library source. It now uses the explicit context-menu action. The pan
helper also checks for an unobstructed pan surface and acknowledges drag state;
floating controls must not intercept its gesture. The save-error browser case
checks dirty-state retention/repair directly, without depending on a development
refresh feed absent from the isolated frontend. No application timeout or safety
window was shortened. The API routing fixture's first invocation lacked Windows
Docker permission; its authorized disposable-storage rerun passed.
Final review also reproduced Add-node Redo reading an absent source body before
the restoration guard. Redo now validates/restores its captured library selection
before node construction; the added regression checks that rejection neither
throws through the event handler nor consumes history. Only the affected editor
checks were repeated; the server performance code and evidence are unchanged.

### Follow-up reassessment

Controlled regressions found and corrected four further gaps:

- Delete now captures the removed nodes' parked connections. Undo restores them
  alongside their definitions, retaining recovery when ports return later.
- Undo of Add, Paste and both Duplicate commands removes recovery entries owned
  by removed nodes, while preserving other nodes' entries. These commands use the
  shared graph deletion/restoration path instead of repeated wire filtering.
- Single-node Duplicate now validates its first application through the same
  preparation owner as multi-node Duplicate and Redo. Rejection leaves nodes and
  history unchanged.
- Editor and save validation now share selection issue identities and retain
  multiplicity, so removing a broken duplicate-ID or unnamed variant is a repair.
  Creating an additional broken selection still fails.

The focused Core, App and API suites passed, as did the real PostgreSQL/MinIO
endpoint-release suite, including incremental variant repair and rejected new
damage. The three headless browser journeys, Core/API builds, App typecheck and
focused lint checks also passed. The endpoint execution owners, access checks
and storage budgets are unchanged. This review does not restart the earlier
timing study or turn its local observations into a production latency guarantee.

Reassessment evidence is in the ignored `artifacts/node-library-reassessment-*`
logs. The pre-fix failures are retained in `node-library-reassessment-red.log`,
`node-library-repair-red.log` and `node-library-variant-edit-red.log`. The temporary
browser frontend was stopped after verification.

### Final completeness check

All planned production changes are implemented. The completion audit added
direct PostgreSQL/MinIO coverage where earlier evidence relied on general
transaction tests: a concurrent repair invalidates an older save's baseline;
rejected Save As creates neither a target nor a receipt; a receipt committed
during preparation wins over the stale snapshot; recovery after a lost response
returns the original result without overwriting a later edit. The test uses an
explicit object-read barrier and settles both operations, with no sleeps or new
production hooks.

The policy tests also cover a new issue beyond the diagnostic display limit,
bounded error size with long labels, and unused invalid definitions not blocking
a healthy save. The managed suite, six policy tests, focused lint/type checks and
documentation checks passed; see `artifacts/node-library-completion-*.log`.
Only tests and this completion record changed in this audit. The previous Core,
App, browser and performance results still apply to identical production code.
Committing, pushing and deployment are outside this implementation plan.

### Adjacent authoring review

Two additional paths were reproduced and fixed after the completeness check:

- First-time Add could dereference a malformed library source's missing geometry
  before the shared validation rejected it. Source-width lookup now tolerates
  missing source/geometry and lets the existing guard report the error, leaving
  the graph and history unchanged.
- Connection inspection treated unresolved library nodes as having confirmed
  empty ports. Editing a source or either wire endpoint could therefore move
  existing wires into session-only recovery, which does not survive reloading a
  saved project. `editNodeConnectionRecovery.ts` now treats these ports as unknown,
  using the same conservative rule as unresolved Subgraphs. Existing wires remain;
  parked wires are not restored without verified ports, and confirmed missing
  ports still retire their wires normally.

The regressions cover missing definitions, malformed definitions, missing
selections, edits at either end of a wire, and normal reconciliation after a
definition is repaired. The focused editor/history runs passed 125 tests; all six
save-policy cases, three headless browser journeys, App typecheck and focused lint
also passed. The save owner and all endpoint/runtime code are unchanged; no new queries, execution
checks, capacity changes or timing allowances were introduced. Evidence is in
`artifacts/node-library-adjacent-*.log`, including the pre-fix failures.

### Test review — 1 December 2026

Keep coverage at its owning boundary: Core tests check selection enumeration;
editor tests check history, clipboard ownership and wire preservation; save-policy
tests check accepted/rejected issue changes; PostgreSQL/MinIO checks cover commit
boundaries and receipt races. Browser journeys retain the user-visible checks.
Similar inputs at different boundaries are intentional; repeated assertions of
the same behavior inside one boundary are not needed.

- Removed the identical repaired-port phase from three unresolved-port cases.
  One positive case now verifies both confirmed wire retirement and retention of
  an existing recovery entry.
- Replaced 100 repetitions of the same node object in capture tests with two
  distinct instances sharing a definition; current/variant deduplication and
  immutable capture reuse remain checked.
- Made the unused-graph fixture genuinely unreachable from Main and corrected
  the multi-graph history test's overstated title.
- Added the missing single-node Duplicate Redo case. Failed Add Redo now checks
  both history stacks and successfully retries after repairing the definition.
  The save comparison also checks moving a broken selection to a different graph.
- Fixed a reproduced flaky managed-test assertion: identify the restored node
  by ID, not its position after deserialization, and compare its type and data.
  The controlled-read helper also cleans up synchronous failures; its non-expiry
  tests use a five-minute admission within the unchanged production limit.

The combined run passed 140 App tests, 13 Core tests and six save-policy tests.
The managed suite, type checks, focused lint and documentation checks passed.
Results are in `artifacts/node-library-test-review-*.log`. This review changed
only tests and documentation; the previous three passing browser journeys remain
applicable to identical application code. No benchmark was restarted.

### Unavailable-plugin correction — 1 December 2026

History restoration reads `projectNodeRegistryState` at operation time, rather
than retaining the registry from the command's render. Related-graph restoration
uses the same live registry. An unavailable type produces a typed Core lookup
error; the library history owner converts only that error into its controlled
rejection message. The public Core error name/message and all successful lookup
behavior remain unchanged. Other plugin exceptions are preserved.

Undo/Redo regressions assert unchanged project, graph, recovery wires, selection
and both history stacks after plugin removal, followed by successful retry after
reenabling the plugin. The multi-graph test checks atomic rejection as well.
The error includes the missing type and tells the user to enable/reload its
plugin and retry. No validation bypass or automatic write replay is introduced.

The focused Core and editor tests, Core build/exports, App/API type checks and
required browser journeys are recorded in `artifacts/node-library-plugin-*.log`.
No endpoint processing, queries, worker settings or timeouts changed; the new
Core error subtype is constructed only on the existing failed-lookup branches.

### Recorded performance qualification

The baseline copied the current API/test sources into an ignored isolated
directory and restored the committed `managed/revisions.ts` from
`b92f5ebbc90cea64b85b7ebe45e17f71350fbe16`. Core/runtime dependencies and traffic
were shared to isolate this save change. Runs were sequential, with the temporary
frontend stopped and no concurrent builds/tests: baseline → candidate, followed
by one reverse-order confirmation. The measured runs took 44.9 and 45.7 seconds.
Earlier overlapping/calibration attempts are not qualification evidence.

Each row below is the range across those two runs, in milliseconds. Each sample
uses eight warmups and 100 measured requests. The concurrent case waits for the
save between samples but times the endpoint separately from the save.

| Captured endpoint workload      | Baseline p50 / p95 / p99          | Candidate p50 / p95 / p99         |
| ------------------------------- | --------------------------------- | --------------------------------- |
| Standalone, idle                | 1.13–1.22 / 1.59–1.61 / 1.73–3.02 | 1.00–1.17 / 1.40–1.54 / 2.02–2.09 |
| Subgraph bundle, idle           | 1.61–1.71 / 2.13–2.35 / 2.79–4.15 | 1.64–1.65 / 2.15 / 4.08–4.41      |
| Subgraph bundle alongside saves | 2.76–2.77 / 3.52–3.92 / 4.00–4.06 | 2.73–2.75 / 3.39–3.40 / 3.49–4.17 |

Captured public requests still perform at most one fresh SQL lookup and zero
object reads; warm internal requests still perform zero SQL/object reads.
No new inspector call, query, cache invalidation, worker or capacity setting was
added to execution or ordinary reference reads. The small concurrent p99 increase
in the first pair reversed in confirmation. Legacy uncaptured control timings and
idle tails varied; these small local samples are not a hosted latency guarantee
or evidence of a speedup. The qualification found no repeatable captured-endpoint
regression and does not grant a new latency allowance.

The separate authoring probe used 4,000 linked nodes, 8,000 selections and a
256 KiB shared source. Inspection measured 0.58 ms p50 / 2.08 ms p95; capture
0.68 ms p50 / 2.16 ms p95. The retained before/after captures shared one source
copy instead of cloning its body per instance. These costs belong to authoring
and saving, not endpoint requests.

Evidence is Git-ignored under `artifacts/`: `node-library-red-20261130.log`,
`node-library-save-red.log`, `node-library-app-final.log`,
`node-library-api-final.log`, `node-library-core-final.log`,
`node-library-managed-green.log`, `node-library-storage-smoke.log`,
`node-library-browser-gate.log`, `node-library-authoring-performance.log` and the
four `node-library-isolated-{baseline,candidate}{,-confirm}.log` files. The
additional Redo failure/fix is in `node-library-add-redo-{red,green}.log`. The
temporary baseline's dependency links and the test frontend were removed/stopped
after verification. No user project, production configuration or deployed
version was changed.

- [x] All three original reproducers fail before and pass after their fixes.
- [x] Restoring history does not create missing library links or overwrite newer definitions.
- [x] Failed restoration does not advance history; existing damaged nodes can still be removed or edited for repair.
- [x] Variant-only usages protect their definitions and display correct counts.
- [x] Failed Cut is non-destructive across supported event paths.
- [x] Hosted saves reject new damage while preserving explicit repair cases.
- [x] Save conflicts, receipts, cancellations and cleanup retain their safeguards.
- [x] Existing damaged data remains readable/exportable; no user data is repaired automatically.
- [x] Required unit, managed, browser, build/type and performance gates have recorded outcomes.
- [x] Execution paths have no added validation, queries or cache invalidations.
- [x] Owning developer docs and the audit identify the final fixes and any remaining limits.
- [x] Unavailable source plugins produce controlled history errors using the live registry; failure preserves all state and supports retry after the plugin returns.

Update this plan, `node-library-integrity-audit.md`, `workflow-publication.md`,
`development.md` and relevant App architecture/history documentation with final
ownership and measured results. Read the local recurrence checklist before any
requested commit/push. Committing, pushing and rollout remain separate actions.
