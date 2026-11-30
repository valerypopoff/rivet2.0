# Node Library integrity audit — 30 November 2026

Status: original reproduced defects and the unavailable-plugin history error
path are fixed and locally qualified. The comparative review and follow-up fix
are documented below. Three bugs were reproduced in an isolated in-memory editor
store before fixes. No user project data or deployment was changed.
Project connections warning changes are a separate part of the same change set.

The remediation and validation record is in the
[Node Library integrity fix plan](node-library-integrity-fix-plan.md).
The subsequent [ownership refactor](node-library-ownership-refactor-plan.md)
records the explicit-operation and history-contract changes separately.

The implementation reassessment also reproduced parked wires being lost on
Delete/Undo, recovery entries left behind by undoing node creation, a first-use
validation bypass in single-node Duplicate, and repair saves incorrectly rejected
after removing a broken duplicate-ID or unnamed variant. These are fixed, with
focused regressions and a managed-storage variant-repair check. They do not
establish which event damaged the originally reported project files.

An adjacent review also reproduced first-time Add throwing on a missing source
body/geometry, and connection reconciliation moving wires on unresolved library
nodes into ephemeral recovery. Add now reaches the existing rejection guard;
unresolved library ports remain unknown during authoring, preserving live wires
without permitting unverified recovery. Tests still require normal wire removal
once a repaired definition confirms that a port no longer exists. These changes
do not modify save or production execution paths.

## What the evidence establishes

The audit followed library creation/edit/deletion, linked-node resolution,
graph and node clipboard operations, undo/redo, workspace switching and save
snapshots, project serialization, bundle remapping and publication validation.

The two originally reported project IDs are no longer present in the local
catalog when checked for this audit. Their retained revision rows are also
absent. This prevents attributing their historical loss to a particular action.
Do not describe any of the bugs below as the proven cause of those files.

There is a known earlier path to the same symptom: before `cf4fd5ecd` on
29 November, cross-project node/graph clipboard payloads copied linked instances
without carrying their project-owned library definitions. That could produce
missing definitions without deleting a library node. The current graph/node
transfer code contains the previously committed preservation/materialization
fixes; that historical bug is not an outstanding implementation task.

## Original reproduced defects

### 1. Graph undo can restore a link after its definition was deleted

Owners:

- `packages/app/src/components/NodeLibraryBuilder.tsx`: `deletePrefabSources`.
- `packages/app/src/commands/deleteNodeCommand.ts`: deletion history and `undo`.
- `packages/app/src/commands/Command.ts`: graph-scoped undo/redo history.

Reproduction using the real hooks and library mutation atom:

1. Start with one linked node and its definition.
2. Delete the linked graph node.
3. The library usage check now finds zero active uses, so deleting the definition
   is allowed. The graph deletion history remains available across library view changes.
4. Undo the graph-node deletion.

Observed: the linked node returns, but its library definition does not.
`inspectNodePrefabInstance` reports `missing-library-definition`.
The history stores removed nodes/connections, not the required definitions.
This is a normal UI sequence, although it includes explicit deletion of a
then-unused library definition and therefore does not prove the reported history.

Fix direction: make history restoration preserve the required definitions or
reject an unsafe restoration explicitly. Do not silently replace a different
current definition or invalidate unrelated history. Cover delete/undo/redo and
node-paste undo/redo, including source edits and project switching.
The implementation also validates Add-node Redo before construction, so a
present definition with an absent/malformed source body cannot throw before the
history-restoration safeguard.

### 2. Deletion protection misses alternate library selections in variants

Owner: `packages/app/src/domain/nodeLibrary/nodePrefabs.ts`,
`getNodePrefabUsages`, used by the library deletion guard and reference badges.

Observed: a valid linked node whose current data selects definition A and whose
saved variant selects definition B reports zero uses of B. The function only
inspects `node.data`; it does not inspect `node.variants`.

The graph clipboard explicitly preserves these alternate selections, so they
are supported stored data even though the current linked-node settings UI
redirects to the source editor. Existing/imported variants can retain them.
The guard can allow B to be removed while that variant still needs it; usage
badges also undercount it.

Fix direction: enumerate current and alternate selections together and count
one graph/node usage per definition. Preserve the live-graph override and cover
repeated references, malformed variant data and variants referencing the same ID.

### 3. Cut deletes nodes even when copying their library data fails

Owners:

- `packages/app/src/hooks/useCopyNodes.ts` catches copy/preparation errors.
- `packages/app/src/hooks/useCopyNodesHotkeys.ts` always follows `copyNodes()`
  with `deleteNodes()` for Cut.

Observed with the actual keyboard hook: cutting a linked node whose definition
is missing removes it from the graph and leaves the previous clipboard unchanged.
No usable copy of the selected node was produced. Undo can recover the node,
but Cut must not report a copy failure and still delete its input.

Fix direction: return an explicit capture outcome and only delete the exact
successfully captured selection. Cover keyboard and native Cut events, missing
definitions (including invalid variants), and preservation of the old clipboard.

## Additional validation weakness

Core project serialization/deserialization accepts a linked node whose
definition is absent. A pure round-trip probe reproduced this. The ordinary
hosted parser uses that project loader and does not add a library-integrity
check; the publication preparation path is stricter.

This does not itself remove definitions, but it allows damage created elsewhere
to be saved. A blanket rejection of every existing damaged file would interfere
with repair workflows. Any follow-up safeguard should distinguish newly created
broken references from pre-existing damage, without adding checks to endpoint
execution. Continuous dependency enforcement remains separately deferred.

## Boundaries checked without a new loss reproduction

- Current serialization writes the supplied `nodePrefabs` map; no library
  pruning was found in the normal serializer or metadata-only updates.
- Workspace save preparation carries the whole project, including definitions.
  In-flight save completion compares the current content and retains newer
  unsaved changes instead of replacing the current library with the saved snapshot.
- Library mutations check project identity, editor lifetime, library workspace
  ownership and read-only state, and reconcile source/graph changes atomically.
- Current graph transfers capture used definitions and remap conflicting IDs;
  cross-project node transfers materialize their copy-time definitions.
- Standalone graph imports reject linked nodes without definitions before
  mutating the destination. Publication checks reject missing reachable sources.

These are bounded code-review/test conclusions, not proof that every possible
editor sequence is safe.

## Verification and retained evidence

- 28 existing App library, graph clipboard, keyboard clipboard and library-state
  tests passed.
- All 10 Core `NodePrefabResolver` cases passed.
- The separate diagnostic probes reproduced all three bugs plus acceptance of
  a broken-link project round trip. Passing existing tests therefore does not
  establish coverage for the newly identified cases.
- No performance or production rollout tests were required or run for this
  read-only investigation.

The probe and output are Git-ignored:

- `artifacts/node-library-audit-20261130.probe.tsx`
- `artifacts/node-library-audit-20261130.log`

To reproduce in a disposable checkout, place the probe at
`packages/app/node-library-audit.local.tsx` so its relative imports and workspace
dependencies resolve, then run:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app exec tsx node-library-audit.local.tsx
```

It creates only an in-memory JSDOM/Jotai workspace. Remove that temporary source
file afterward. No production or local project database is used by the probes.

## Comparative review — 1 December 2026

Baseline: develop commit `b92f5ebbc90cea64b85b7ebe45e17f71350fbe16`.
The reviewed library/save changes improve the demonstrated failure paths:

| Concern                 | Change relative to the baseline                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Failed Cut              | Deletion requires the exact successful capture and rechecks delayed confirmation ownership.                                                     |
| History                 | One preparation owner restores required missing definitions, retains newer valid ones, reconciles wires and rejects before state publication.   |
| Variants                | One Core enumeration owns current/inactive selections, with separate diagnostic locations and counted issue identities.                         |
| Saving                  | New local library damage is rejected; existing damage can be reduced using the stored target's exact baseline.                                  |
| Save races and recovery | Existing identity, revision, topology, receipt and preparation-cleanup boundaries remain authoritative and have real PostgreSQL/MinIO coverage. |

The current results cover 140 App tests, 13 Core tests, six save-policy tests,
managed release/save cases, and three browser journeys. The latest test-only
review did not change application code; its evidence is retained under
`artifacts/node-library-test-review-*.log`. Source review confirms that the new
project inspection is called by saving, not endpoint execution or ordinary reads.
The recorded baseline/candidate timing pairs show no consistent median/p95
increase. Their 100-request samples and variable tails cannot establish a
production p99 guarantee. No live production timings were collected in this review.

### Unavailable source plugin — fixed 1 December 2026

A structurally valid captured definition can depend on a plugin that is no longer
registered when history is restored. Previously, connection reconciliation raised
a generic `Error: Unknown node type`, bypassing the controlled rejection path.
Command closures could also retain an older registry and overlook plugin removal.

Restoration now reads the current registry at the atomic state boundary, including
related-graph preparation. Core exposes a typed `UnknownNodeTypeError` with the
same public error name and message as before. Only that error is translated into
`NodeLibraryRestorationError`, explaining which type is unavailable and asking the
user to enable/reload its plugin and retry. Unrelated plugin failures retain their
original error instead of being misclassified.

Real hook tests cover both Undo and Redo: project, graph, recovery wires, selection
and both history stacks remain unchanged after rejection; enabling the plugin
allows the same entry to succeed. Multi-graph history also rejects before any
graph is published. No definitions, nodes or wires are discarded on failure.
Evidence is in `artifacts/node-library-plugin-*.log`, including the pre-fix failures.

### History memory tradeoff

Captures deduplicate a source within an entry and reuse unchanged before/after
captures for merged edits. Independent entries still retain independent copies.
An isolated probe retained 32 distinct source objects for 32 captures of a
256 KiB source. That is 8 MiB of source payload across the entries, not an exact
browser-heap measurement. This is additional editor memory compared with the
baseline, which retained no library source for these entries. No failure or
production endpoint overhead was demonstrated by this probe.

The review probe and output are Git-ignored:
`artifacts/node-library-final-review-probe.ts` and
`artifacts/node-library-final-review-probe.log`. The original missing-definition
events still cannot be attributed to a particular historical action; these fixes
do not reconstruct already lost definitions.
