# Project bundles

The project tree shows an external reference count for a bundle with saved
references outside it. The count groups by target project. Clicking it opens
the same **Project connections** diagram as the bundle menu, with bundle members
and external projects grouped separately. The former external-reference list
dialog has been removed. Closing the diagram returns focus to the opening link
or menu target without expanding or collapsing the bundle.
The diagram includes all members and their Saved latest dependencies recursively.
It follows references only toward the referenced project; unrelated consumers of
a shared library, including those consumers' own dependencies, remain outside
the map. Each arrow still represents one declared direct reference.
**Open project** uses the normal editable editor tab.
`bundle-project-connections.spec.ts` verifies both diagram entry points and focus
restoration. Keep the ordered Bundle actions assertions in `bundle-merge.spec.ts`
and `bundle-comparison.spec.ts` aligned with the final Project connections action.
The shared bundle icon is an outlined box with a plain top face and inherits the surrounding text color.

[Published endpoint revision history](workflow-publication.md#published-endpoint-revision-history)
opens a history tree with the root and captured dependencies, including
outside projects. It keeps their recorded folder paths and opens the frozen
revisions.

`useWorkflowBundleActions.ts` owns the project-tree bundle action state,
conversion and duplication requests, modal initiation and completion callbacks.
`useWorkflowLibraryController.ts` supplies tree reconciliation, selection and
menu state and preserves the panel's public interface. The existing modals own
their operations, while comparison and drag/drop retain their dedicated hooks.
After duplication or upload, expansion uses the committed folder's stable ID
and current ancestors from the fresh tree, including a move that occurred before
the refresh completed. An obsolete action still reconciles the mutation while
suppressing its automatic expansion and notification.
Deletion completion carries each deleted project's ID through editor cleanup.
A delayed deletion preserves a different project at the old path, including
its unsaved tab and local revision state.
Editor deletion uses the existing project-command queue. An earlier in-flight
open finishes before its deletion is applied, so a late load cannot reopen the
deleted member. The same ordering covers ordinary project deletion.
Queued commands read the current workspace store directly, so a load completed
in the previous command is visible before React renders the next frame.
The [bundle actions separation record](bundle-actions-separation-plan.md)
documents the behavior contract and local verification.

## Explicit Studio Server containers

PostgreSQL/S3 installations create authored bundles by converting ordinary folders.
Use **+ New folder**, arrange its projects, then choose **Convert to bundle** from
the folder context menu. There is no **New bundle** action or creation dialog at
the library root or in folder menus; the conversion action uses
the same bundle icon as the project tree. **Upload bundle** is available only outside
bundles. A bundle root and every ordinary folder beneath it hide that action;
**Upload project** remains available there.
A bundle owns every descendant project, including disconnected projects and ordinary
subfolders. It has no entry/main project. Ordinary folders may contain bundles,
but bundles cannot nest. Existing folders are not converted automatically.
Conversion back to an ordinary folder removes grouping only. Projects, references
and publications survive. Ordinary folders must be empty to delete; bundles have
a separate recursive deletion flow.
The bundle context menu groups Download, Duplicate, conversion, Merge, Compare and Project connections
under **Bundle actions**, immediately after Rename bundle. The submenu opens
with hover, click, Enter/Space or ArrowRight/ArrowDown. Keyboard opening focuses
the first action; Escape/ArrowLeft returns to its trigger.
The trigger and editor context menus share the solid triangular SVG in
`packages/app/src/assets/icons/submenu-arrow.svg`, preserving the editor's
7-by-14-pixel shape rather than using a font glyph.
It opens on the right, with content-sized width and single-line action labels.
When space is tight, the main menu shifts left to reserve room for the submenu
instead of flipping it to the left. Busy/capability guards apply to its actions.
The main menu tracks its virtual anchor while open and shifts vertically as well
as horizontally, including after window resizing or reopening at another location.
Download, Duplicate and Convert to ordinary folder form the first submenu group,
followed by separate Merge and Compare groups, then **Project connections** as
the final action. Duplicate reuses the project
menu's copy icon; conversion to an ordinary folder uses the folder icon.
Separators appear only before available groups. New folder retains its separate
section in the main menu.
The older-server compatibility case in `bundle-comparison.spec.ts` also checks
the full action order: unavailable Merge/Compare actions stay hidden, while
Project connections retains its own final group. This prevents legacy capability
fixtures from enforcing the menu layout that preceded the connections action.

### Comparing bundles

On managed installations advertising `bundleCompare`, choose **Compare with
another bundle…** from a bundle context menu. The clicked bundle starts as Newer.
Choose Older, review every project in the matching table, and confirm **Compare
bundles**. Unique bundle-relative paths, then names, prefill one-to-one suggestions;
ambiguous rows require a choice. **No corresponding project** is explicit.
Duplication creates fresh project IDs while preserving graph/node IDs, so project
ID equality cannot establish duplicate correspondence. The reviewed mapping is
authoritative. Swapping reverses that mapping; cancelling a draft changes nothing.
The unpaired Newer list appears only when it contains projects and uses the same
project-name and relative-path labels as the counterpart choices, without storage
extensions. Narrow matching tables show their column labels above each stacked
cell. The scrollable content keeps
the footer actions reachable; Escape closes an open choice menu before the modal.
The setup uses the standard Atlaskit dialog/body, shared dark surface and blurred
backdrop, project-settings header/close control and bundle-dialog sizing/footer.
Older receives initial focus; Cancel, the corner close control and backdrop click
discard only the draft and restore focus to its opener. Shared button sizing and
disabled styles keep Swap/Cancel consistent with the right-aligned primary action.
The Older/Newer selectors display only bundle names when closed, with their paths
underneath; open options retain paths for disambiguation and path-based search.
The icon-only Swap button exchanges both names and paths and keeps an accessible
label. On narrow screens each path stays with its selector above/below Swap.
Comparison roles are consistently **Older** and **Newer** in the matching table,
tree, toolbar and editor. Root and editor labels put the role before the actual
bundle name; bundle names themselves are preserved, including when roles swap.

The Server tree shows both selected bundles, including subfolders and disconnected
members. Either paired row opens the same real **Newer** project. Edit, undo, save,
and resolve conflicts normally; an open dirty tab is activated without reloading
it. **Older** stays pinned to Saved latest at setup. The comparison sidebar offers
only **Exit comparison** in its normal toolbar; failed saved-change checks add
a contextual **Retry check** action. Swap and project matching stay in the setup modal.
To capture fresh saved versions, change roles or review changed membership/locations,
exit and start a new comparison. Unsaved edits remain in their original real tabs
and are excluded from the saved Older reference.
Both sides highlight the active pair. Collapsed ancestors retain the ordinary
library's selected-descendant cue without reopening folders the user has closed.
Comparison rows reuse the ordinary project's row sizing and neutral selection
background, without an accent outline. Older uses half the selection opacity to
distinguish it from editable Newer. Long names truncate within one row. The
hover text retains full project names and relative paths; bundle headers expose
their full locations on hover for same-name bundle disambiguation. The
expected Paired status is omitted. Newer shows Added in green, Removed in red
and Changed in yellow. Older-only members also appear at their old relative
locations under Newer as read-only Removed inspections; Older omits the old
Only in older label. These rows never create or restore server projects.
The toolbar keeps the role labels and Exit without extra help text.

Changed is calculated by the read-only `/compare/changes` route using the
reviewed project mapping, pinned Older revisions and current Newer drafts.
It uses Core's `compareProjects` engine, just like the editor, instead of hashing
serialized project files. Node movement, color/size changes, comment nodes and
other differences the editor ignores do not produce a Changed badge. Paired
project names and paths are labels, so renaming a paired project does not count;
node/graph renames and other meaningful settings still count. Core's identity
helper owns the same target normalization for the saved checks, editor node
highlights and inspected field differences. A Subgraph calling a matched Older
project and its corresponding Newer project
is unchanged when only that binding differs. Reselecting a matched target may
also record picker scope or explicit Saved latest; picker scope is ignored for
these bound targets and missing version is equivalent to Saved latest. An
unmatched target, opposite-side binding, different graph, Published/latest
change or changed boundary still counts. Normalization never mutates either
project or changes the IDs used for saving and execution. Standalone project
comparison retains its existing behavior.
Distinct revision IDs alone do not imply changes. Reads compare two pairs at a
time (at most four artifact reads), releasing each batch's parsed contents before
the next batch. SQL connections are released before artifact reads, and the existing
30-second request deadline still applies. Checks refresh after saves and are cancelled
on session changes. Unsaved edits have their own Unsaved indicator; they do not
automatically mark saved content as Changed. A failed check is shown explicitly
rather than treated as unchanged. No database migration or workflow execution changes are involved.
A failed saved-change check offers **Retry check** without saving, reopening a
project, changing the reviewed mapping or advancing the pinned Older revisions.
Only explicit retries are made; successful checks remove the recovery control.
Sessions without matched pairs skip this request entirely.
Pair availability errors stay with the current reviewed versions and mapping;
a new review clears errors from the previous review. Switching pairs alone retains
other pairs' errors until they are reopened.

Newer-only projects compare against an empty reference and remain editable.
Older-only projects use a transient read-only inspection: no server file, save,
run, or recoverable virtual tab is created. Removed graphs open a read-only ghost
view; saving a real Newer project from that view cannot restore the deleted graph.
Only an explicit **Exit comparison**, in the sidebar or editor, restores the
ordinary library. Closing any or all tabs, opening an unrelated tab, or losing an
attached comparison keeps the two reviewed bundles available. A detached pair
loses its selected highlight; click a row to reopen it. Native Newer-member
navigation still follows its pair. Closing an inspection uses normal tab replacement;
Exit does not override that selection. If closure cannot complete, its tab remains
available with a located error for an explicit later close, without automatic retry.
Native navigation cancels an in-flight pair read without discarding the review or
replaying the failed/cancelled open. A read failure retains a previously displayed
pair only when its exact owner and actual project ID still match, including
Older-only inspections. Reloading just the iframe detaches the pair but retains the review;
selection is not replayed automatically. A full dashboard reload still ends the
transient session. Closing inspections releases their reference view and temporary
context. Recovery filters only workspace metadata, preserving authored payloads
and real project contexts even when their keys resemble inspection IDs.
A later standalone comparison also wins over an in-flight bundle attachment;
cancellation cleanup preserves any inspection document it has taken over.

Comparison-only, side-aware ID equivalence suppresses copied internal Subgraph,
alias, variant and Library-source owner IDs. Real target/version/boundary changes
remain visible, including a Newer node incorrectly targeting the Older bundle.
No authored reference is rewritten for comparison. Older ghost ports use captured
in-bundle Latest/Published definitions, with saved boundary fallbacks for unavailable
definitions; they never borrow Newer's dependencies.

The read API captures bounded catalogs in one metadata snapshot, then fetches only
selected Older project blobs and visible direct definitions, never whole-bundle
execution closures or dataset blobs. Reads propagate cancellation/deadlines; parsed
immutable references have an eight-entry/64 MiB serialized-size cache. This needs
no schema migration, indexing, backfill or background job. See the
[implementation and acceptance plan](bundle-comparison-plan.md) and
[editor bridge](editor-bridge.md) for the ownership contract.
The user-facing matching, editing and navigation guide is
[Comparing Studio Server bundles](../../packages/docs/docs/user-guide/working-with-projects.md#comparing-studio-server-bundles).

### Merging saved project changes

On a managed explicit bundle, drag its tree row onto another bundle to open the
merge review with that destination selected. The source is the dragged bundle;
the target row is the destination. This gesture only opens the review: it does
not move either bundle or commit a merge. Cancel returns focus to the target row.
The pointer preview uses the same merge icon as the context-menu action over a
valid bundle target, and the ordinary bundle icon over a valid move target.
It hides outside valid tree drop targets, including over the editor iframe, and
returns when the pointer re-enters a target. The preview cannot intercept the
drop and is removed when the gesture ends or is cancelled.
Alternatively, choose **Merge into another bundle…** from the context menu and
select a destination. Only changed, new or ambiguous projects appear in Choose
project changes. Clear replacements and new-project additions are preselected
and marked Suggested in their menus;
the user can change or skip them before committing. An untouched duplicate replaces
the empty chooser with a warning-colored No saved project changes to merge block
and cannot submit an empty merge. The chooser has no selected-count badge. Skipping
all changed projects leaves their controls available for reselection; it does not
claim the saved projects match.
The source bundle and its unsaved editor changes are left intact;
only saved drafts are read.
The tree advertises the additive bundleMerge capability. Older APIs that support
bundles but lack the merge routes do not expose this action in a newer web UI.
They also reject bundle-to-bundle drops. Self-drops and bundle nesting remain
blocked, while ordinary folder/project moves keep their existing behavior.

The modal asks for matches only for source-bundle projects referenced by
the selected content. Choosing Use existing does not copy that source dependency
and stops dependency expansion there. Another explicitly selected replacement
can still update that destination project. Choosing Add copies the dependency and checks
its references too. Shared dependencies appear once. Clear required-project
matches are filled automatically as they are discovered. Existing choices and
custom paths are preserved during validation and manual refresh. Removing a
selected branch removes its now-unused dependency additions.

Duplication creates new project IDs while retaining graph/node/port IDs. Change
detection compares saved definitions, attached data and datasets after normalizing
duplicate project ownership, mapped internal references and discovery-only hints.
New revision IDs alone are not evidence of an authored change. Candidates use
unique relative paths, then unique names, then unclaimed shared graph identities.
Competing matches stay manual. A graph-only match remains visible even if its
normalized contents match: graph IDs are useful suggestions, not proof of ancestry.
No lineage schema is introduced and names never become authoritative identities.

The dialog uses the existing dashboard modal, themed Atlaskit selects, checkboxes
and buttons. Choose project changes, Match referenced projects and Review changes
use the same bordered cards as the existing bundle-export modal. Compact project
rows show names and paths together; there are no search or selected-only controls.
Both selection sections use tables with the same padded headers and divider lines
as Review changes. They name their source and destination columns and stack cells
with per-row labels on small screens. Project paths, dropdowns and the review
omit the internal .rivet-project suffix; path editing
adds that suffix only to the API value and preserves actual file identity. Duplicate
name/path labels are collapsed while nested paths still disambiguate projects.
Replace and Use existing options format the project label as inline code in both
the menu and selected value; the plain-text label remains available to search and
accessibility. The addition field is named Project name, with optional folders
still supported. The modal opens directly at Destination bundle without a general
introductory paragraph; saved-draft semantics remain documented here.
The section descriptions say Only changed and newly added projects are listed and
The projects above reference these other projects. Choose their counterparts in
the named destination. Reference details are labeled Referenced in N places;
each location starts with the bundle name, omitting its ancestor folders while
preserving the project path within the bundle and graph/node details.
Replacement projects already chosen by another row are disabled with an explanation.
Empty-source, empty-destination and missing-destination
states explain the next action.

Review changes shows each selected source and destination action/path. Legacy
datasets are omitted from the modal's columns and explanatory text; their existing
storage and replacement behavior is unchanged. Its source column includes the
source bundle name. The header shows the full source-to-destination bundle paths.
The footer explains what is still needed;
Merge projects stays disabled until the current review and warning acknowledgements
allow it. The header/footer remain visible while the content scrolls.
The dialog grows with its content within the existing viewport margins,
without a fixed 900px ceiling. Small dialogs retain their natural height.
The merge modal removes Atlaskit's extra body padding: its header, content and
footer own a single 18px horizontal inset, and the close button sits at the
dialog's top-right corner.
Escape closes an open dropdown before it can dismiss the dialog. Long errors live
in the scrollable content with a short footer notice and View error link, so actions
remain reachable on narrow screens.
The review is reached by normal scrolling; there is no redundant Review changes
shortcut in the footer.

Matching catalog metadata stays mounted while a new preview is pending or fails,
preserving editable addition paths and input focus. Only a fresh preview matching
the current choices and fingerprint can authorize a merge. Reselecting the same
destination or action does not reset choices or custom paths. Named graph matches remain editable after
validation; graph IDs are shown only to distinguish duplicate names. The optional
mappedGraphs preview field supplies this presentation metadata; an older API can
still expose its selected mappings through the Change graph fallback.
Changing a project's action or counterpart clears that project's old graph
choices. The API also ignores obsolete graph matches for added/replaced projects:
their imported definitions retain their own graph IDs. Empty source bundles need
no content comparison, and empty destinations can suggest additions from metadata
before normal validation reads the selected projects.

`useWorkflowBundleMergeController.ts` owns the modal session's choices, preview
debounce/cancellation, retained catalogs, suggestion cache, warning acknowledgements
and mutation settlement. Add behavioral changes through its named commands;
`WorkflowBundleMergeModal.tsx` owns option presentation, rendering, select events
and DOM focus/scrolling. The parent still owns modal identity, opener focus and
tree reconciliation. Ordinary previews omit suggestions and retain the last
comparison; an explicit empty suggestions array replaces that cache. Retained
catalogs and suggestions never authorize a write. The existing transport still
owns receipt recovery and never automatically replays a merge.

Replacements keep destination project IDs, names, filenames and locations. New
projects receive fresh IDs and may use ordinary nested folders. Project contents,
attached data and dataset snapshots are replaced together, including dataset
removals; old saved revisions and published snapshots retain their old sidecars.
Endpoints, web-app publication records, schedules, recording history and server
settings are not copied or republished.

Internal references are rewritten to the selected destination counterparts using
Saved latest. Bindings outside the source bundle retain their versions. A binding
to an existing destination member's Published snapshot still validates and runs
against that snapshot when the same merge replaces the member's Saved latest
draft. It cannot accidentally validate against the replacement's new definition.
Published applications that intentionally call Saved latest dependencies may observe the
changed drafts; merging is not coordinated publication or endpoint cutover.
Legacy graph aliases retain their project-reference/Saved latest semantics;
Subgraph-only targetVersion or targetBoundary fields do not change alias behavior.
For kept dependency counterparts, ordinary merge validation reads the selected
destination definition without downloading the unused source definition merely
to compare port snapshots. Missing-graph diagnostics identify the selected target;
port changes do not become compatibility blockers.

Duplication preserves graph/node/port IDs, so the normal duplicate/edit/merge case
needs project mapping only. Missing graph identities in an existing counterpart
get explicit graph choices. Core adopts the selected graph's current inputs and
outputs and preserves surviving wire IDs; port changes do not require reselection.
Missing active imported graphs still block. Inactive graph issues and newly
broken incoming destination callers are location-specific warnings that require
acknowledgement. Incomplete advisory index coverage remains visible. Unresolved
internal project mappings always block, including inactive bindings, so recognized
references cannot silently keep pointing into the source bundle.
Review locations use full catalog paths and identify saved variants so equally
named projects remain distinguishable. The review also counts kept counterparts.
Library call activity follows Core's effective source-node behavior. A disabled
flag on a linked wrapper cannot downgrade a call that actually executes into an
inactive warning; disabled or unused Library source definitions remain advisory.

The two authenticated routes are POST /api/workflows/bundles/:id/merge/preview and
POST /api/workflows/bundles/:id/merge. Preview is read-only and abortable; commit
uses the existing structural admission and namespace receipt recovery. The opt-in
suggestChanges=1 preview query compares the two bundles when selecting a destination
or refreshing the review. Comparison reads use batches of at most four projects,
the existing deadline and byte budget; ordinary selection previews do not repeat
the full comparison. Suggestion reads never expand the commit fingerprint's
authoritative read set or authorize a write. Source and
consumed counterpart revisions, bundle identities, membership and addition paths
are rechecked under the topology lease and ordered row locks. A concurrent edit
to a consumed project requires a fresh review; an unrelated draft edit does not.
All destination draft/addition pointers and the receipt commit in one transaction.
Artifact preparation remains outside SQL locks, with reference-aware cleanup.
The durable result includes the exact acknowledged warnings and their locations;
observational recovery returns the same result. Concurrent identical admissions
commit once, and opposite-direction merges serialize through the topology owner
with stale consumed revisions requiring a fresh review.

Do not resend an uncertain merge automatically. The client makes one observational
receipt lookup; unknown outcomes require refreshing before another action. A
committed merge whose tree refresh fails still reports committed success with a
refresh-needed notice. Existing hosted revision/conflict tracking protects dirty
active and inactive tabs and offers explicit reload/keep-local decisions.
The success toast appears only after a committed/recovered merge and an accepted
fresh tree. A failed or superseded tree read retains the refresh-needed warning
without claiming that the displayed list is current. While the commit is pending,
the controls and dismissal are disabled; an unconfirmed outcome offers Close and
requires a tree refresh before another merge.
Command admission also covers events queued before those disabled controls render.
Refresh and close synchronously abort the reviewed request, and submission rejects
that retired request. Once a merge starts, queued refresh/destination commands
return before resetting catalogs, drafts or comparison state. A definite rejection
preserves the edited form and still requires an explicit fresh review.
An artifact-storage read failure stops the preview with a sanitized 503 error,
including for inactive calls, rather than claiming a graph-compatibility warning.
Merge remains disabled until a fresh review succeeds. Manual Refresh review clears
the obsolete error and performs one read attempt; writes are never retried.
Only explicit Core graph-contract failures can become compatibility warnings.
Database or unexpected read errors abort the review; corrupt or mismatched saved
revision identities block even inactive calls. Known inactive missing-graph or
unpublished-version issues remain acknowledgement warnings.

Limits remain 256 projects and 512 folders per bundle, 64 MiB of prepared write
content and 128 MiB of analyzed definitions/datasets. Review output is capped at 2 MiB.
Definition and dataset byte limits are checked before parsing their large payloads.
Cached revision reads recheck both the revision owner and parsed project ID; a
shared/corrupt revision pointer cannot bypass identity checks. UUID case variants
cannot make a bundle its own merge destination.
Incoming checks cover current saved drafts and active endpoint/web-app snapshots
within the destination, with bounded SQL-selected edges rather than a project-blob
or historical-revision scan. New revision reference summaries are inserted with
the merged revisions; no backfill, schema migration, new worker or Kubernetes
change is required. Filesystem/SQLite and extracted Desktop bundles retain their
existing capability boundary and do not expose this action.

Implementation and validation details are tracked in the
[bundle merge plan](bundle-merge-plan.md). UI ownership, baseline characterization
and validation are recorded in the
[Bundle Merge controller refactor](bundle-merge-controller-refactor-plan.md).
Regression owners are
bundle-merge-plan.test.ts, bundle-merge-suggestions.test.ts, managed-bundle-merge.test.ts, the real local
PostgreSQL/MinIO bundle-merge contract, web bundle-merge.test.ts, existing hosted
revision/recovery tests and headless bundle-merge.spec.ts. The API/web/browser
tests are enrolled in their existing CI lanes.
`yarn studio-server:verify:web-pure` includes `check:bundle-merge`, which checks
the controller, Merge/Delete views, pure helpers and focused merge fixtures.
Merge and explicit-bundle browser scenarios share a fallback API guard that
blocks ambient requests and rejects unclaimed mutations. Keep debounce and no-op
request counts in the clock-controlled merge case, rather than adding sleeps or
duplicating full browser journeys.
The queued-command cases measure dispatched previews and consumed JSON responses
separately. A superseded preview may reach the route fixture and then be aborted
before its body is parsed; snapshot the consumed-response counter before expecting
the next consumed response. Keep the independent exact request-count assertion so
the test still detects an unexpected preview or repeated mutation.

**Delete bundle** is available for empty and non-empty bundles. The shared modal
requires an exact, case-sensitive name match (no trimming) before enabling its
destructive action. The displayed name is selectable/copyable text. The compact
layout has no inner card or visible input label; the input retains its accessible
name and confirmation description and uses a full-width 38px control. Register
the dialog in the shared dashboard theme selectors, including the black
translucent/blurred blanket and zero-padding Atlaskit body, rather than falling
back to Atlaskit's tinted blanket and extra inner padding. Browser checks cover
computed theme, input size, desktop compactness and narrow-view controls.
Cancellation immediately retires deletion admission, including a Delete event
queued before React removes the dialog. Reopening requires fresh name confirmation.
Pending deletion disables dismissal and resubmission;
errors retain the confirmation and explain lost-response recovery without an
automatic retry. Open member tabs, including unsaved edits, are closed only after
confirmed deletion. A failed follow-up tree read does not turn a committed delete
into an error or trigger another delete.
Bundle conversion, duplication and deletion report a successful list refresh only
when their refresh returns an accepted tree. A request superseded by concurrent
editor reconciliation returns no tree and is not proof of success, even when its
error callback was suppressed. Keep the committed mutation separate from that
unconfirmed refresh: warn that the list needs refreshing without repeating the
write or restoring closed tabs. The deletion browser regression covers this race
with the last member tab open, failed tree reads, retained sidebar and a warning
rather than a green success notification.

`POST /api/workflows/bundles/:id/delete` requires the existing authenticated,
same-site bundle-intent guard and `{ name, relativePath }`. The managed service
locks topology, verifies the current bundle identity/name/location, locks its
subtree and project rows, and deletes the complete group in one transaction.
The shared project-deletion helper retains publication safeguards (unpublish
workflow endpoints and web apps first), transactional artifact-GC enqueueing,
project health removal and execution-cache invalidation. Independent workflow
recording history retains the existing project-deletion/retention semantics; no
new recording purge is introduced. Any failure rolls back
all members, folders and GC intents; unrelated/shared projects and similarly named
siblings are untouched. No schema change or Kubernetes rehearsal is needed.
Regression owners: `managed-bundles.test.ts`, `managed-catalog.test.ts`, the real
PostgreSQL/MinIO explicit-bundle contract, and `explicit-bundles.spec.ts`.
The managed contract injects a later-member deletion failure and checks both
project metadata and exact artifact-GC intents roll back; successful deletion
queues the member revision keys through the existing reference-aware outbox.

**Convert to bundle** validates every descendant project's saved draft, endpoint
publication and independently pinned published web-app snapshots before changing
the folder. Each distinct revision is read once. Authored cross-project bindings
(Subgraph nodes, legacy references/aliases, Library source nodes, disabled nodes and
saved variants) cannot target a project in another explicit bundle. Internal targets
and ordinary external projects remain allowed. A 409 response identifies the caller,
saved version, target and other bundle. Conversion failures open a persistent,
accessible modal, not a toast, without optimistically changing the tree. The
`bundle_cross_bundle_reference` error code selects specific repair guidance:
retarget calls, save drafts and republish/unpublish affected endpoint or web-app
snapshots, then explicitly retry conversion. Other errors retain their details
and warn that a lost response needs a tree refresh before retrying; they do not
claim a write was rolled back. The shared modal provides backdrop, focus trapping,
Escape/close actions and a scrolling body with a visible footer on short screens.
Closing never retries a request. Local-upgrade prompts stay suppressed while it
is open. The browser regression covers actionable errors, no duplicate toast,
explicit retry/reopen, keyboard dismissal and long diagnostics on a short viewport.
Unsaved editor content is not inspected or saved automatically; missing Library
definitions do not hide other authored bindings.

`managed/bundle-conversion.ts` reads immutable project blobs outside topology/row
locks, with at most 256 members and 128 MiB across selected saved snapshots; datasets
are not downloaded. Before assigning the bundle ID, the existing topology lease
and member row locks protect a recheck of paths, draft/endpoint/web-app revisions and
current target membership through commit. Concurrent source edits require a retry;
concurrent target conversion/moves cannot bypass the final membership check.
Web-app publication/unpublication also locks its workflow row, fencing changes to
independent app revision bindings until conversion commits. Unreadable/mismatched
source revisions fail closed; parse failures identify the project/version without
logging or returning snippets from its contents. Conversion back to ordinary
folders and idempotent requests for an existing bundle do not scan project blobs.
This guards new conversions, not an automatic repair of existing invalid bundles
or a global reference lock on subsequent authoring/moves. The existing empty-bundle
API remains compatible, but is not used by the UI. Duplication and portable upload
remain available. Regression owners: `managed-bundles.test.ts`,
`remap-bundle-project.test.ts`, the real PostgreSQL/MinIO explicit-bundle contract,
and the rejected-conversion case in headless `explicit-bundles.spec.ts`.

Focused verification from the repository root:

```sh
yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/managed-bundles.test.ts src/tests/remap-bundle-project.test.ts src/tests/project-bundle-import.test.ts src/tests/project-bundle.test.ts src/tests/managed-subgraph-access.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api test:async-managed
yarn studio-server:ui:observe explicit-bundles.spec.ts
```

The integration command provisions and removes only its own disposable local
PostgreSQL/MinIO containers. The browser command uses the local application or
preview at `PLAYWRIGHT_BASE_URL`; set `PLAYWRIGHT_HEADLESS=1` and
`PLAYWRIGHT_SLOW_MO=0`. Its API fixtures do not send conversion writes to a live
deployment. No Kubernetes rehearsal or database migration is required for this guard.

Bundle creation/duplication and ordinary folder creation/rename validate their
complete destination through the same folder-path rules used by later operations.
In particular, folder names ending in `.rivet-project` are rejected before storage
work rather than creating containers that folder APIs cannot address. Import also
checks every declared workspace folder against server path/name rules before
preparing projects; it rejects non-canonical names instead of silently merging or
renaming folders. No database migration is needed for these checks.

Desktop cross-project target bindings remain read-only in the editor, but are
executable from an extracted portable bundle (or a compatible project loader).
Desktop target labels use the version-qualified referenced project snapshot to
show the project title and full graph name, including graph folders. An opened
project tab's title is a fallback while reference discovery is pending; unknown
project/graph names fall back to their stored IDs. This is display-only: it does
not rewrite bindings, choose another version or make cross-project targets editable.
The old “Run this target from…” instruction is not shown in node bodies or settings.
Read-only target labels wrap long/unbroken names inside the node rather than
overflowing the canvas; full graph paths are preserved, not truncated or rewritten.
The desktop bundle Playwright check covers readable labels before Run, absence of
the instruction, long names in a narrow node, tab-name/graph-ID fallback while a
snapshot refresh is loading, resolved names after completion, tab switching and
actual child execution. Labels do not retain the previous tab's reference
snapshot while discovery is pending.

### Subgraph encapsulation

Bundled projects may be targeted through Subgraph only by projects in the same
explicit bundle. Ordinary projects remain reusable from both ordinary and bundled
callers. A bundle has no entry project; published endpoints can still start any
published member directly. This rule is graph-reference policy, not a new user
authorization boundary or a restriction on opening projects.

The Subgraph **Graph source** control offers **This project**, **Same bundle**
(only for bundled callers), and **Other projects**. Same bundle lists all sibling
members, including nested folders; the picker starts at the bundle's contents,
omitting the bundle root and its ordinary ancestors. Other projects lists only ordinary projects
and preserves their folder hierarchy.
Old saved internal targets are displayed under Same bundle without rewriting them.
After conversion to an ordinary folder, a saved Same bundle hint displays as Other
projects, preserving usable ordinary calls instead of stranding the selector.
The same applies when only the target moves out of the bundle. Once the catalog
has loaded, actual selected-target membership takes precedence over that UI hint;
an unselected Same bundle picker retains its chosen mode. The settings source
buttons and graph dropdown share one tree snapshot and refresh together when the
dropdown opens. Caller membership changes invalidate the tree and pending target
requests, without editing authored references or marking the project dirty.
Changing source clears the previous target intentionally. Missing/inaccessible
targets retain their saved IDs and wire boundary for repair; saving unrelated edits
does not silently remove or retarget them.

Shared preview definitions remain available for displaying existing ports and
wires, but are not permission to select a graph. Each dropdown visit refreshes
the catalog and its visible expanded projects. Graph choices stay disabled until
that project's current preview succeeds; pending or failed reads cannot reuse an
older cached boundary. Readiness is tracked per project/version, so one successful
preview cannot clear another project's failure. A catalog-refresh failure removes
the stale choices instead of presenting them as current. Closing/reopening retries
without modifying the saved node; ordinary local node-body selectors still avoid
catalog requests.

`SubgraphProjectTarget.callerProjectId` is additive transient metadata assigned by
Core from each actual graph owner, never trusted from node data. The managed
`subgraph-access.ts` owner checks target/caller membership in one live SQL statement,
using workflow-ID lookups plus bundle ancestors, without reading revision blobs.
Browser previews/execution and Node executor requests include the caller ID;
requests without a caller cannot load a bundled target through those HTTP routes.
Internal root snapshot selection for endpoints, schedules and maintenance remains
available without a caller. It does not authorize any subsequent graph edge.

The loader's optional `validateTarget` hook rechecks cached targets too: an allowed
caller must not authorize a different nested caller sharing that snapshot. API,
hosted Browser, hosted Node and Evaluation loaders implement it. Ordinary custom
loaders stay source compatible. Access checks are not cached across runs or topology
changes. A move/conversion can therefore invalidate an old outside call; the next
run fails clearly instead of selecting a different project. In-flight graph runs
are not protected by a topology lock or retroactively aborted.

Hosted Node permission checks are service requests, not browser operator sessions.
The API operator gate admits only authenticated executor **GET** requests to
`/api/workflows/subgraph-projects/:projectId/execution` and `/access` (in addition
to the executor's other explicitly listed service routes). Both the proxy and
executor tokens are required; this works with key or OAuth UI authentication,
without a UI cookie or trusted-client bypass. The route still checks live bundle
membership and caller identity. Do not replace this with a broad Subgraph-route
or `/api` exemption, remove cached-target validation, or forward operator cookies
from the executor.

Managed bundle-policy denials carry `subgraph_bundle_scope_forbidden`. The hosted
loader reports a same-bundle restriction only for that explicit 403 code; generic
401/403 responses identify service authentication/access failures instead. Missing
targets, service failures and connection failures are distinct. Permission checks
require 204, use a deadline, and do not follow redirects. Error-body inspection is
bounded and never displays raw upstream HTML, credentials or arbitrary messages.
An unpublished target selected as **Published** returns the existing API status
409 with `workflow_publication_missing`, not 404. The hosted loader recognizes
that exact status/code/selection combination and asks the user to publish the
target or choose **Saved latest**. Other conflicts stay generic; changing only
an HTTP status or error message cannot masquerade as a bundle/publication decision.

Regression ownership: `trusted-clients.test.ts` exercises the real operator gate
in key and OAuth modes with no UI session/trusted IP, including wrong/missing
service credentials and neighboring routes/methods. Executor
`subgraphProjectLoader.test.mts` covers transport, domain-error classification,
caller/version preservation, published snapshot datasets/revision identity,
cancellation of oversized/stalled denial bodies, missing publication diagnostics
and fail-closed responses. The required browser lane
includes `hosted-subgraph-auth.spec.ts`: it creates its own local PostgreSQL and
MinIO containers, an authenticated real API and the built hosted Node executor.
Both single-host and replicated executor configurations are exercised; the latter
uses the real HA session handshake and derives service URLs from its loopback
runtime-config URL. This is a local protocol/auth proof, not a cluster-rollout test.
Two Subgraphs call different graphs of one sibling and return distinct values;
each cold single-node call, whole-graph runs, repeated runs and a warm single-node
call must succeed. A never-published sibling is also exercised through the real
API and editor, checking the actionable publication failure before returning to
a valid graph. Moving the target to another bundle between its
snapshot read and cached permission check must fail. Its internal `/access`
requests are real HTTP requests, never Playwright mocks, and have no operator
cookie. The test proxy preserves those actual service headers rather than repairing
missing/wrong credentials; negative requests verify that distinction. Each repeated
run must deliver fresh root completion and Subgraph result events, not merely retain
the previous run's successful node styling.

The `hosted-subgraph-auth`, `hosted-save-as` and `backend-restart` browser tests
share a test-scoped Playwright runtime. PostgreSQL and MinIO use disposable
`tmpfs` data directories and `--rm`. The fixture stops its children and removes
its containers after success, failure or timeout, even if diagnostics fail.
Before launch it records a unique `rivet.test.hosted-subgraph=<uuid>` owner in
the current Playwright run's temporary directory. Both the CI and observe
runners check unfinished owners at teardown so a worker crash during setup
cannot strand a running store. Cleanup targets only matching container IDs
and keeps the images cached for future runs.

If the whole runner is killed or Docker is unavailable, inspect
`docker ps -a --filter label=rivet.test.hosted-subgraph` and confirm the owning
test has ended before removing its exact IDs. Other runs may still be active.

To reproduce locally, build the API and hosted executor first, serve the web
preview on loopback, then run:

```powershell
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
$env:PLAYWRIGHT_BASE_URL = 'http://127.0.0.1:5174'
yarn studio-server:ui:observe hosted-subgraph-auth.spec.ts
```

Docker must be available for this fixture. No cluster, production credentials,
ambient database/bucket or paid provider rehearsal is used. API test enrollment
and the executor package test commands run the focused regressions in existing CI
lanes. `test:source` remains safe for the source-only repository-contract lane;
`test:runtime` runs after compiled Core/Node artifacts are restored in the web-test
lane. The package's `test` runs both locally. No new deployment step or database
migration is needed.

A passing local proof does not update an installed server. Release the API and
hosted executor together through the normal pinned-image CI/deployment workflow.
This service-auth fix needs no project edits, bundle recreation or republishing;
adding an operator cookie to executor requests is not a workaround. Until that
release is deployed, an older server can still deny service-only `/access`
requests even though an operator-authenticated request for the same caller passes.

Capability-4 portable manifests enforce the same member/ordinary boundary during
closure validation, including editable Desktop entry overrides. Server exports
also validate actual source membership before collection and final publication,
so another bundle's project cannot be smuggled in as an ordinary dependency snapshot.
Legacy referenced-graph aliases are unchanged; this policy applies to Subgraph nodes.
Regression owners: `subgraphBundleScope.test.ts`, `managed-subgraph-access.test.ts`,
the Core cached-caller test, `project-bundle-import.test.ts`, the real PostgreSQL
explicit-bundle integration matrix and headless `subgraph-bundle-scope.spec.ts`.
The picker regression covers a target moving out and back while settings stay
open, unchanged save state, and conversion of the caller's bundle to a folder.
It also holds then rejects a cached preview and verifies that another sibling's
successful preview does not re-enable that failed graph choice. Clicks on those
disabled choices and a failed catalog refresh preserve the clean project; reopening
after recovery restores usable choices.
The same tests assert that Same bundle omits its root/ancestors while retaining
nested member folders. `explicit-bundles.spec.ts` checks conversion icon parity,
absence of folder-scoped creation, and upload visibility at ordinary ancestors,
prefix-sharing siblings, bundle roots and descendants. The real managed round-trip
contract rejects both legacy and capability-4 uploads at a bundle root and nested
folder and verifies that rejected imports do not change the catalog.

Migration 16 adds nullable, unique `workflow_folders.bundle_id`. Membership is
derived from the hierarchy into tree/editor bindings, not stored in project files.
The tree advertises `capabilities.explicitBundles`; filesystem/SQLite compatibility
backends reject new container operations. Folder moves retain the UUID. PostgreSQL
topology locks and deferred constraints reject nesting through predecessor folder
operations too, checking final paths rather than temporary move prefixes. Startup
verification checks the column, uniqueness and enabled trigger/function bodies.
Ordinary folders skip deferred ancestry scans. Execution and recording writes do
not acquire the topology lock. Saving an existing project also leaves its folder
chain untouched: the workflow row lock protects its current location, and saves
must not acquire topology after that row lock. The managed integration regression
holds a topology lease while both unchanged and edited full-service saves finish;
checking only the final workflow UPDATE would miss folder-preparation regressions.

Legacy restore recognizes the four source-owned topology triggers and the
recording-evidence deletion trigger, matching their full PostgreSQL trigger
definitions and function bodies, public namespace,
language, invoker security and absence of function-local configuration. A matching
name is insufficient: custom triggers, altered guards, cross-table dependencies,
RLS and inheritance still block replacement before deletion. Migration SQL and
checksums are unchanged; the restore boundary accepts the guards already installed
by migrations 16 and 20. The disposable PostgreSQL/MinIO migration test covers successful
restore plus changed bodies, security/configuration, disabled/replaced/custom
triggers and an unrelated table referencing Rivet. Unrelated SQL/S3 sentinels
must survive the complete import/verification cycle.

Authenticated POST operations under `/api/workflows/bundles` provide creation
(`/`), conversion (`/kind`), preview (`/:id/preview`) and duplication
(`/:id/duplicate`). They require `X-Rivet-Bundle-Intent: 1`, reject cross-site
requests and use maintenance-owner routing. Preview fingerprints hierarchy,
membership and selected revisions; duplication rechecks under topology/member locks.
Preview and both copy paths verify each revision's workflow owner before reading
project/dataset artifacts, then check the saved project identity after decoding.

**Duplicate bundle** is one click, with no modal or confirmation. The UI sends
`{ automatic: true }` to `/:id/duplicate`. The server copies every member's latest
saved draft (not its published revision), including disconnected projects and
subfolders. Unsaved editor content is never captured or saved. An inline status
and disabled duplicate menu item identify the pending operation; long names are
ellipsized without pushing the folder-creation control outside the sidebar. A synchronous
guard also suppresses repeated clicks until it settles. Success names the copy
and explicitly says it used saved versions and excluded unsaved edits. Retained
definition warnings appear as a non-blocking warning instead of a preview dialog.
The notification summarizes their count and a Unicode-safe, 160-code-point example;
the API retains the complete warnings. Large warning arrays are not pasted into
a screen-obscuring toast. Conversion and duplication share one visible operation
state as well as the synchronous guard: both menu actions are disabled while either
operation is pending, and the sidebar identifies the operation. Completion or
failure clears both controls. There are no apparently enabled actions that the
pending guard silently drops. Browser regressions hold each operation in turn,
check another bundle's controls, and render 256 warnings on a short viewport.

The server derives the destination from the source's captured parent. Under the
existing topology lease, it allocates `Name copy`, `Name copy 2`, etc. using indexed
exact-path checks, without overwriting an existing folder/bundle. Generated names
retain the suffix within 255 UTF-16 code units without splitting a Unicode code
point. Selection is bounded to 10,000 names; exhaustion fails with rename guidance.
Concurrent copies serialize name allocation, but source blobs are still prepared
outside SQL locks. The captured hierarchy/revision fingerprint is rechecked under
the topology lease and source row locks before exposing any copied metadata.
A concurrent source edit/move fails cleanly rather than mixing revisions.

The previous explicit API (name, parent, version and reviewed fingerprint) and
preview endpoint remain compatible for older clients; they are no longer used
by the duplicate UI. They retain Published selection with saved-latest fallback.
No automatic retry follows an error or lost response: refresh the tree before
manually trying again. A committed copy is not undone by a failed tree refresh:
the old tree stays visible, and the completion warning explicitly says the copy
was created and asks for a tree refresh, not another duplicate. Superseded refreshes
are not mistaken for failures. Expansion is applied after refresh so a preceding
tree snapshot cannot clear the new copy's expanded state.
Conversion in either direction uses the same post-commit refresh handling: a
failed read preserves the last visible tree and warns that conversion completed,
with instructions to refresh before trying again. It must not show the conversion
failure modal for a successful write. Browser regressions cover both directions,
one write only, retained tree rows and released operation controls.
The headless explicit-bundle suite injects both an actual aborted duplicate response
and a post-commit tree failure, checks there is one request with no automatic retry,
retains the source row, and checks pending layout with a 245-character bundle name.
The shared `remapBundleProject` helper assigns fresh project identities and remaps
internal Subgraph/legacy references, prefab sources and saved variants. Graph/node/
port IDs survive. Internal targets become saved-latest; external targets and their
version settings remain shared. Dataset ownership is remapped without changing rows
or dataset IDs. Unfinished variants survive; Code strings and URLs are not rewritten.

Limits are 256 projects, 512 folders and 64 MiB decoded project/dataset content.
Capture resolves the root through its unique bundle ID and fetches only its
subtree. SQL limits of 257 projects and 513 folders detect over-limit containers
without materializing every installation folder or an arbitrarily large bundle.
Root handling compares stable paths, not object identity between query results.
Artifacts are prepared outside SQL; one transaction exposes the entire copied group.
Stale/failed operations expose no partial group. Existing reference-aware cleanup
handles unused uploads and uncertain commits. Lost responses are not automatically
retried: refresh the tree first. Copies have no published routes, enabled schedules,
publication/recording history or copied server credentials. External services and
shared configuration are not sandboxed. Coordinated publishing/merge-back is not added.

New portable imports create explicit containers. Capability-4 imports preserve
membership and subfolders. Both legacy and capability-4 imports reject destinations
at or inside existing bundles. The managed importer checks the destination while
holding the topology lock in its transaction, so stale menus and direct HTTP calls
cannot bypass the rule. Rejected imports discard prepared revisions and expose no
partial folders or projects. Ordinary ancestors containing bundles may still accept
uploads as new sibling bundles. Previously imported folders are not converted automatically. The
archive's root artifact is only an initial Desktop/Node selection, not an
entry-project property on the container.

Remote Debugger grouping uses server-qualified explicit bundle identity only.
The action bar shows one square **?** button immediately before **Stop Remote
Debugger**, sharing the overflow button's dimensions but using the Stop button's
text font and size (not the overflow icon's larger font). Observation statuses,
runtime-version information, channel, retained-run selector,
incomplete-history notices and **Go to debugger source** actions live
in the standard **Remote Debugger details** modal instead of inline banners.
Details update while open; dismissing the modal never disconnects the session.
Run selection is not rendered over the canvas. It retains
the same runtime/selection owner inside the modal and remains hidden for loaded
recordings and non-managed debugger connections.
The channel label sits above a full-width shared Atlaskit run dropdown.
The dropdown menu uses a fixed-position top-level portal above the modal, so the
modal body's scroll/overflow containment cannot clip options. Keep the menu's
bounded scroll height; do not make the entire modal overflow-visible to fix it.
The browser regression selects the first and last of eight retained runs and
checks portal removal on dismissal. No follow/pin mode or follow button is exposed.
Do not substitute unstyled native controls. The modal omits generic
"Remote Debugger is active" placeholder text; only actual observation details
and notices are announced.
Escape handled by the run dropdown closes its menu without dismissing the modal;
Escape outside an open menu retains normal modal dismissal.
The details retain their live `status` role for screen-reader announcements.
Source navigation closes the modal, and switching projects resets its open state.
Detached-session notices remain accessible through **?** even without a Stop button.
`remote-bundle-observation.spec.ts` verifies button dimensions/placement, focus
return, Escape/Done/close dismissal, source navigation, live terminal details,
project switches through the outer dashboard and reconnects while open,
alongside the existing streaming, mixed-version, membership and HA replay cases.
Cross-project calls never expand membership; standalone projects stay independent.
Explicit desktop manifest grouping remains supported. Start/stop from any opened
member. Closed members are not opened automatically. Membership changes reconcile
joins/departures and fence late events while retaining remaining members' sessions.
An authoritative tree deletion clears a tab's hosted membership without closing
the tab, rewriting content or saving edits. Initial loading and failed tree reads
are not authoritative empty trees. Membership helpers receive only opened-tab
metadata; streamed graph snapshots are not inputs or subscriptions for grouping.
Hosted tab normalization retains the bundle key (including explicit null) when
repairing other legacy tabs. Explicit hosted detachment never falls back to an
old portable-manifest hint; desktop tabs without hosted metadata still use theirs.
Passive projection also checks membership. Root lifecycle bookkeeping can settle
eligible children called from outside without painting the outside caller.
Old browser builds must reload to adopt the policy.
Shared disconnect hooks use the same callback-isolation helper as ordinary
executor lifecycle subscriptions, so async consumer failures are reported without
an unhandled promise rejection. Keep explicit Core type imports in these hooks;
the App lint gate disallows inline `import()` type annotations.

Optimistic folder move/rename updates reconcile descendant project bundle IDs
from the resulting hierarchy, not just their paths. This makes newly opened tabs
use the correct membership before the background tree read completes, including
when that read fails. Moving an ordinary folder into/out of/between bundles
updates all descendants; moving a bundle or an ordinary ancestor retains nested
bundle identities. The returned moved-root identity takes precedence over the
old tree, covering a concurrent conversion. No project content or references are
rewritten. `workflow-tree-ops.test.ts` owns these regressions; the browser move
check opens the moved project while follow-up tree reads fail.

Verification owners: `remap-bundle-project.test.ts`, schema migration tests,
registry/observation tests, the explicit-container contract in `test:async-managed`,
and headless `explicit-bundles.spec.ts` / `remote-bundle-observation.spec.ts`.
The debugger browser matrix includes HA replay completion, child failure and
active shared-stop cases:
open A/B/C from one explicit bundle, connect from C, and execute A → B → C on
another backend. It fills the bounded history before connecting and again during
streaming (evicting the active start), then reconnects the one shared socket onto
the other backend. Every member retains **Stop Remote Debugger**, its own live
node outputs and Run Activity; completion/failure settles the correct member
views. An unrelated standalone tab stays independent, and stopping from B
disconnects the shared observer without sending workflow controls. Existing
non-HA cases still cover abort, mixed versions, source reopen, external calls and
membership deletion. `helpers/latestDebuggerFixture.ts` supplies the same real
two-owner authenticated relay used by the focused HA replay browser tests; no
production services or cloud rehearsal are involved.
Transport replay warnings are consumed before project-event routing, so a
history gap cannot masquerade as a terminal graph error in any bundle member.
Per-owner event deduplication and the logical session survive physical reconnects;
bundle membership and tab-lifetime fences are not reset by reconnecting.
Managed latest connections distinguish **explicit subscription** from transport
recovery. The relay freezes each browser writer's retained-history boundary at
subscription and adds `rivetHistory: true` only to those retained browser frames.
The handshake also freezes channel-filtered `historyThrough` positions per
owner/incarnation (at most 8,192 entries, using the existing retained-event bound).
The editor retains its **first logical subscription** positions until explicit
Stop/replacement, rather than replacing them with a later socket's snapshot.
Thus a socket lost before receiving an old start cannot turn it into a new run
on recovery, while a root admitted during the disconnection remains eligible.
Identical repeated handshakes on one verified socket are idempotent; malformed
or contradictory handshakes still fail closed. One shared Core position parser
validates both the snapshot and deduplication cursors; no wall-clock comparison,
new service or per-channel history buffer is involved.
Managed peer hellos also freeze the source's own sequence frontier for that peer
stream. Replayed source events carry a private ring provenance bit; browser
delivery uses `rivetHistory: "peer"` even if they arrived after the browser's local
snapshot. A previously unseen recovered root cannot prove that it started after
the original observation, so it is not imported into a fresh page/session's list.
This includes previously unseen runs accepted while the peer link
was unavailable. Already-admitted live roots retain their selection, controls and
recovery; ordinary missed runs on an intact peer link still recover automatically.
No provider call, execution command or recording is replayed. Peer provenance is
kept within the same globally bounded ring, never a second replay store.
Older peers without the optional frontier retain their compatibility behavior.
Stored event payloads, event IDs, recordings and execution ownership are unchanged;
only the authenticated peer hello gains the optional frontier. Events beyond the
local catch-up boundary are live unless explicitly identified as recovered peer
history; channel filtering and the existing replay/queue bounds still apply.

Each browser debugger session retains at most **eight observed roots**, protecting
the selected entry when evicting older entries. The catalogue and its
serialized event buffer are memory-only, never persisted to browser storage.
A full page refresh destroys them. A fresh connection also ignores roots from
before its subscription, rather than repopulating from shared server history.
The picker in **?** initially says **Waiting for a new run**. Completed roots
observed on this page are labelled **History** from their existing lifecycle
state, not from a second history flag. Selection reconstructs retained events
through the existing reducers without execution or write commands. Selecting
history changes only the current view. A strictly newer relevant admission
automatically selects the new root, even after pausing the previous one. A
metadata-only admission watermark (independent of selection) prevents outputs,
terminals, duplicate starts and late older roots from interrupting history
inspection. A caller becoming relevant through an open member follows the same
admission ordering. Switching views never resumes/aborts another execution.
Manual selection requires an explicit retained-run key at the runtime/session
boundary. Unknown, evicted or missing keys are no-ops, not implicit requests to
select another run. Newest-run selection belongs only to admission ordering;
there is no separate follow-mode API.

An unexpected socket loss suspends readiness but retains the logical session,
selection and event cursors. After a verified handshake, missed history recovers
the selected run or a newly admitted relevant run normally, without replaying
commands. **Stop Remote Debugger**, target replacement and channel replacement
retire that authority; a subsequent explicit connection waits again. Previously
displayed results may remain static after stopping; reconnect does not repaint
them as a new run. Older managed servers without browser-history markers retain
their existing attach behavior; generic debugger adapters are unchanged. The
server's shared 8,192-event/32-MiB replay buffer is not wiped by a browser refresh:
other admins and accidental reconnects still need it. Saved Run recordings are
independent and are not deleted or changed by refreshing the editor.

Regression owners: `latestDebuggerRuns.test.ts` covers excluded initial history,
temporary history selection, admission ordering, live tails, explicit reset and
automatic missed-run recovery;
`latest-debugger-channels-ha.test.ts` checks browser history markers and unchanged
live/peer identities, and that later foreign-channel traffic does not enter the
subscription snapshot. `managed-debugger-channels.spec.ts` executes real local
processors through standalone default and HA named-channel sockets, selects
locally observed completed history, explicitly stops/reconnects, then drops a live
socket and verifies continuity and exact physical invocation counts without sent commands.
It also duplicates the initial handshake and interrupts initial replay before
any old root arrives, verifying recovery still waits instead of animating it.
The HA journey additionally disconnects the peer links before creating the old
run, subscribes through the backend with empty history, then restores the links.
API and App regressions prove unseen peer history is marked/excluded while known
live roots continue receiving recovered events and scoped controls remain exact.
The browser journeys additionally overflow the eight-run limit and refresh the
page while server replay history still exists: the list stays empty until new
work is observed. The default-limit unit regression also covers temporary history
selection and subsequent automatic selection without increasing the eight-run cap.
The fault fixture retains only open/connecting peer links and releases closed
socket references, including failed retries while peer traffic is paused.

For local verification, run the focused App session/catalogue/transport suites
and API channel/peer-replay suites, then use the required headless browser runner
against an isolated frontend (leave the existing local installation untouched):

```powershell
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
$env:PLAYWRIGHT_BASE_URL = 'http://127.0.0.1:<isolated-port>'
yarn studio-server:ui:observe managed-debugger-channels.spec.ts --workers=1
```

This is local regression evidence, not GKE qualification or deployment approval.

Only executed members have new flow data. Closed tabs are not opened automatically,
and a newly opened member does not retroactively acquire an already-admitted run.
`managed-bundles.test.ts` covers source changes during artifact preparation and
failure of a later upload, asserting that no copied metadata becomes visible and
only prepared copy artifacts are offered for reference-aware cleanup.

### Plan and delivery boundaries

The first-class-container plan has the following acceptance surface. These are
implementation boundaries, not a claim that a deployment has already been upgraded.

| Planned behavior                                                                                                                      | Implemented owner / regression evidence                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Explicit folder identity, derived membership, no entry projects or nesting                                                            | Migration 16, managed tree projection, schema tests and PostgreSQL integration                                   |
| Create, convert, rename/move and empty-container deletion without rewriting references                                                | Existing folder operations plus bundle routes; integration and browser checks                                    |
| Duplicate all members and subfolders with fresh identities, internal rewiring, shared external references and selected saved versions | Shared remapper, managed duplication service, copy-execution integration                                         |
| Unpublished copies, no copied routes/schedules/history, no silent saving or partial group exposure                                    | One-click saved-copy UI, concurrent automatic naming, rollback integration and preparation-failure tests         |
| One debugger session from any opened member; no grouping by inferred references                                                       | Explicit membership helper, registry/routing tests and browser streaming matrix                                  |
| Membership changes/deletion retain edits and reject late events                                                                       | Guarded editor binding reconciliation, registry lifetime fences and deletion-during-streaming browser regression |
| Keep existing portable artifacts, desktop runtimes and storage compatibility paths working                                            | Existing import/Node contracts retained; unsupported backends advertise no new container actions                 |

Coordinated publication and endpoint cutover remain outside this container plan.
Merge-back between copies is specified separately in the
[Bundle merge implementation plan](bundle-merge-plan.md) and is implemented for
managed saved drafts with only needed project/graph correspondences. Container-level download
reuses the existing portable archive
and job owner rather than introducing another transfer format or scheduler.
Deployments apply migrations through the existing migration owner before serving
the updated API; no manual project conversion or new Kubernetes component is needed.

### Folder move consistency (schema 17)

The managed PostgreSQL tree follows `workflow_folders.parent_relative_path`.
Migration 1's move function rewrote paths but retained the moved root folder's
old parent. A successful move could therefore reappear under its former parent
on refresh, even though its projects already had their destination paths. This
affected ordinary folders as well as explicit bundles; the browser was not the
source of the stale hierarchy.

Migration 17 replaces that function and assigns the destination parent to the
moved root, retaining the two-phase path rewrite, wildcard escaping and topology
lease. Historical migrations remain immutable. It also repairs existing parent
metadata from canonical paths in the same transaction. Before writing, it checks
that all folder paths are canonical and every non-root destination parent exists.
Ambiguous or missing paths abort the migration for operator review; it does not
invent folders or discard records. Bundle/workflow identities, revisions, dataset
blobs, publications and endpoints are preserved. Unrelated application tables in
a shared database are not changed.

This function change alters the verified schema fingerprint. Schema-16 images
cannot verify/restart against schema 17, so the rollback floor is 17 and adoption
requires the supported maintenance upgrade, not a widened compatibility window
or a manual live SQL patch. See [deployment contracts](archive/deployment-operations.md#schema-17-folder-parent-repair).

`verify-managed-workflow-schema.mjs` runs the real schema-16 failure, transactional
repair, invalid-input rollback, nested/root/ordinary-folder moves, wildcard names,
collision rejection and saved-data preservation on disposable PostgreSQL.
Rejected repairs and moves compare the complete folder/workflow/revision/publication
snapshot, including timestamps, rather than checking only that the root survives.
`hosted-subgraph-auth.spec.ts` additionally drags an explicit bundle through the
real HTTP API and checks the persisted tree and its visible location after reload.
These are local regression checks, not production/provider qualification.

### Concurrent tree reads

A move is atomic in PostgreSQL, but the tree projection must be atomic too.
Reading folders and projects through separate pool queries can mix the folder
list from before a committed move with project paths from after it, temporarily
placing bundle members at the root with `bundleId: null`. Publication headers can
similarly disagree with the selected draft revision during a concurrent publish.

The managed catalog captures folders, joined workflow/revision summaries and web
app publication headers in one short `REPEATABLE READ, READ ONLY` transaction.
Queries run sequentially on its single connection; no topology lock or writer
lease is acquired. The connection is released before tree projection or legacy
object-storage stats backfill, so slow blob reads do not hold a database snapshot.
The HTTP tree shape and cached-stat bulk-query behavior are unchanged.

The disposable PostgreSQL gate commits a real move between the folder and project
reads. It verifies that the in-flight response retains one coherent old location,
the next response sees the new location, both retain all members and bundle
identity, and an injected read failure rolls back/releases the connection before
a successful subsequent read. Unit coverage keeps stats backfill outside the
read-only transaction, including its best-effort cache write.
The same PostgreSQL gate checks moving an enclosing ordinary folder, empty bundles
and two simultaneous moves of one source: one succeeds, the stale contender gets
`P0002`, and the resulting parent topology remains canonical.

### Namespace mutation contract (unreleased schema 17)

The same unreleased migration gives every folder an immutable `namespace_id`.
`id` remains its path in existing tree/UI contracts; `namespaceId` is additional
authoring metadata and is never written into project files or portable archives.
Managed project entries advertise `namespaceProtocol: 1` and retain their existing
immutable project ID. Folder moves preserve `namespace_id`; deleting/recreating a
path creates a different identity. This is not a rewrite of the hierarchy model.

Managed move, rename and ordinary deletion requests use
`POST /api/workflows/namespace/mutate`, with an operation UUID, ten-minute client
admission deadline, command and expected source identity. A move also supplies the
destination folder identity (`null` means the library root). Project deletion
checks the draft revision the user confirmed. Stale/replaced sources or targets
return 409 without modifying data. Even an empty bundle must use the dedicated
name-confirmed bundle deletion route, not ordinary folder deletion.
Old path-only HTTP mutation routes return 428 with refresh guidance after their
existing body validation. Folder/project creation, project copying and project
upload call the guarded structural owner directly; there is no alternate HTTP
write path or storage-mode selector. The old move, rename and delete handlers
retain their parsers and schemas but contain only the compatibility rejection.
Trusted internal catalog calls retain their explicit API. The
[project-tree route cleanup record](project-tree-route-refactor-plan.md)
documents the preserved admission, result and recovery contracts.

One managed transaction owns the topology lock, receipt check, identity checks,
catalog operation and durable result. The catalog reuses that transaction; it
never opens a nested connection while the lease is held. Ordinary folder creation
and deletion acquire topology before parent/child checks and row locks too. This
prevents a child from committing beneath a concurrently deleted parent.
`managed/topology-lock.ts` is the single lock-key owner; bundle and namespace
services share it rather than declaring separate coordination locks.
Folder-to-bundle conversion also checks the selected `namespaceId` after acquiring
the topology lock; it cannot convert a replacement folder that reused the path.
Inline rename captures the selected item when editing begins, not from a row
that may have been replaced by a background refresh while the user was typing.
Unchanged-path operations reuse the guarded transaction too; they do not borrow
a second pool connection while holding the only available connection.

`workflow_namespace_receipts` binds each UUID to the complete canonical request
and result. A repeated identical request returns its committed result; reusing an
ID for another request fails. An unknown expired operation cannot start a write.
Receipt reads are observational (`POST /namespace/recover`); they never retry work.
The browser sends a modifying request once and, after an uncertain response, may
look up its receipt once. An unknown outcome remains explicit and requires a
library refresh, not a silent write retry. Admission is capped at 15 minutes by
the server; receipts older than their deadline plus 24 hours are pruned in bounded
batches during subsequent mutations. There is no extra worker or timer. Restore
and explicit storage reset clear receipts with their owning catalog.

One-click bundle duplication uses the same receipt policy and the digest-only
`/namespace/receipt` lookup. The older `/:id/duplicate/recover` remains an
observational compatibility adapter, not an unguarded write path.
Accepted duplicates retain preparation outside SQL locks.
Concurrent repeats may prepare unused immutable objects, but exactly one copied
group commits; unused preparation uses the existing reference-aware cleanup.
Recovery can return a committed result even if its source bundle was later deleted.
All managed structural authoring paths now use this contract: folder/project
creation, moves, renames, deletion, single-project copying/upload, bundle
creation/conversion/copy/delete/import, and editor Save As. Publication and
ordinary in-place saves retain their separate revision/publication contracts;
they are not silently replayed or converted into structural commands.

`workflow-mutation-contract.ts` owns the structural command/admission types and
canonical digest bytes. `managed/structural-admission.ts` owns lock order,
destination identity checks and transaction/receipt composition. Single-project
creation/copy/upload is implemented once in `managed/project-creation.ts`; it no
longer opens a save transaction while retaining a source transaction. Immutable
artifact preparation happens outside SQL; identity, selected revision/publication,
destination vacancy and prepared pointers are revalidated before one commit.
An occupied explicitly named destination fails rather than overwriting another
project. A generated copy/upload name may instead reprepare, as described below.

Structural HTTP requests carry `mutation` (UUID, admission deadline and selected
source/destination preconditions) and explicit namespace/bundle intent. Updated
tree responses advertise `capabilities.namespaceMutations`; old unguarded managed
writes are rejected with refresh guidance, never treated as an implicit opt-out.
Legacy filesystem/SQLite adapters and offline migration callers retain their
existing compatibility APIs; these are not a bypass for managed HTTP requests.
Trusted internal calls still use the same preparation/commit implementation and
lock order, but do not need an HTTP acknowledgement receipt for each new call.

`POST /namespace/receipt` is authenticated, observational recovery by operation ID
and the SHA-256 digest of the exact admitted command. Upload/archive contents are
not resent for recovery, persisted in receipt rows, or echoed in diagnostics.
The stored result is the exact HTTP response envelope, including folder/project
wrappers. A committed result is returned even after later moves or deletion.

Save As retains its ability to create missing folders: the browser captures the
deepest existing ancestor identity and target revision. The writer verifies that
ancestor and the still-missing chain before creating it under the topology lease.
The browser uses the same shared virtual-path normalization as the API for this
lookup. Accepted backslashes and trailing whitespace in the relative path must
not make an existing folder appear missing. The original submitted path remains
unchanged in the write and receipt hash.
Ordinary saves remain immutable-project/revision-bound and do not take a global
topology lock for content-only edits. A lost acknowledgement never reruns a save.
This does not expose a new hosted File-menu action: hosted mode still hides Save
As. Its API/provider fallback is verified separately from the ordinary UI authoring
journey. Desktop/browser providers and their menu policy are unchanged.

Release qualification probes send an explicit root-destination admission for their
new fixture uploads (`lib/structural-fixture-admission.mjs`). They do not silently
fall back after rejection or add a write retry. Additive admission fields remain
readable by the retained older non-strict JSON fixture readers.
Cross-owner notification probes select guarded rename from the created project's
advertised protocol. Capacity cleanup records its created project identity and
revision, inspects and unpublishes only that unchanged fixture, then uses guarded
deletion. Replacement IDs, edited revisions or unexpected web-app publications
block cleanup rather than following the path to somebody else's data.
The existing source/compiled shared-contract layout is retained: exact new
cross-package edges target the shared DTO/digest leaves and existing HTTP-error
utility, and are reviewed individually in the import-boundary debt registry.
The architecture gate is not weakened or changed to a count allowance.

Rename and drag/drop share `reconcileNamespaceMove`. For the guarded protocol,
sidebar and editor bindings come from the existing fresh, ID-bound reconciliation;
the command response is not applied as an optimistic tree snapshot. Optimistic
tree/path-only bridge updates are retained only for non-recovered compatibility
responses. Drag identities are captured when the gesture starts. Project settings
track the selected immutable project ID rather than following a replacement at
the same path. Background mutation reconciliation queues the synchronization
owner directly instead of fetching the full tree before its authoritative fetch.
Existing revision/lifetime fences remain in place; unrelated foreground refresh
paths are not rewritten by this consolidation.

The real PostgreSQL gate includes the reproduced parent-delete and path-reuse
failures, stale-folder identity, deletion revision guards, receipt replay/recovery,
expired admission, replaced destinations, same-connection no-op paths and
simultaneous duplication. The browser move regression loses
the successful HTTP acknowledgement deliberately and checks recovery without a
second modifying request, preserved unsaved editor changes, saving to the moved
project's new path and persisted tree/reload verification. It also checks missing
authentication/intent, cross-site intent, malformed admission (400) and rejection
of legacy unguarded managed writes (428). The frontend transport suite covers
network/5xx/invalid-JSON acknowledgements, unknown/failed recovery and 4xx rejection
without a write retry. Existing inline-rename, ordinary move and compatibility
bridge scenarios remain local browser regressions.
The structural-authoring browser regression also loses successful create, copy,
upload, conversion, bundle deletion and bundle import acknowledgements against
disposable PostgreSQL/MinIO. It verifies persisted results after reload, one
modifying request per operation and digest-only recovery. The real SQL/factory
gate checks dataset preservation, no artifact uploads inside transactions,
expired admission before preparation and replaced Save As ancestors without
leaving partial folder chains. These are local checks, not provider qualification.

### Persistence composition and operation ownership

The compiled PostgreSQL structural-mutation gate observes SQL ownership per async
call chain, not with a process-wide active-transaction counter. One request may
prepare immutable artifacts while an independent request owns the topology lease.
`structural-sql-lease-guard.mjs` still rejects preparation by the lease holder or
its inherited continuations, including while COMMIT is pending. The existing
after-release settlement hook clears that exact lease marker; callback return
alone is not release proof. Nested scopes retain ancestor lease markers.
`managed-transactions.test.ts` deterministically overlaps an independent upload
with a held transaction and checks the holder, pending-COMMIT continuation and
after-release continuation. The previous global counter fails this regression.
This is test instrumentation only: production lock ordering, receipt atomicity,
preparation admission and uncertain-write rules are unchanged.

`managed/catalog-mutations.ts` is the SQL-only move/rename/delete implementation.
Its explicit `CatalogTransaction` carries the leased client and commit/rollback
hooks. The public catalog facade starts a topology-owned transaction for trusted
standalone calls; namespace requests pass their existing transaction directly.
Neither path replaces a context's transaction factory or borrows another pool
connection. In-place saves and publication keep their separate revision contracts.
`withCatalogTransaction` is the sole application-level topology-lock owner.
Receipt execution requires that owned transaction and does not lock again;
catalog SQL helpers consume the existing client/hooks. PostgreSQL statement
triggers and stored-function locks remain defense in depth, not redundant
application calls to remove.

`remapOwnedDatasets` changes dataset metadata ownership on a private prepared copy,
preserving dataset/row IDs and contents. Project copy and identity-changing Save
As use it before object upload. Ordinary copying preserves authored references,
target versions and unknown fields. Bundle copying separately retains its existing
member-reference rewiring policy (including saved-latest internal targets); that
policy is not applied to ordinary copies. Destination bundle membership remains
authoritative: copying never grants access to protected members or automatically
copies dependencies to conceal an unavailable reference.

Generated project-copy/upload names use at most eight preparation attempts under
the original admission deadline. Selected source revision/publication and
destination identities stay frozen. Only a successfully returned pre-write name
collision may reprepare outside SQL. No catalog/final-receipt write occurs for
that decision. Exceptions, generic uniqueness errors and uncertain COMMIT/ROLLBACK
acknowledgements stop immediately. The same logical UUID and prepared project ID
are retained across attempts; the terminal catalog result and receipt commit
together. Known-unused objects go through reference-aware cleanup; objects whose
transaction outcome is uncertain remain untouched for reconciliation. Explicit
names still conflict instead of being changed silently.
Admission is also checked before every generated-name lookup and immediately
before artifact upload: a slow/contended search cannot continue preparing new
work after its original deadline. The transaction still rechecks admission after
an already accepted upload; expiration never authorizes a retry.
Bundle import and duplication apply the same boundary before **each member's**
revision upload (including retained duplicate receipts). A slow source read may
therefore prevent the first upload; expiry during an accepted upload prevents the
next one. Completed preparations are queued through reference-aware cleanup and
no partial bundle becomes visible. An in-flight upload is allowed to settle;
expiration neither cancels it mid-write nor starts another preparation attempt.
Identity-changing/structural Save As and reviewed ownership repair also recheck
admission after their source/provenance reads and before preparing a new revision.
Ordinary in-place saves have no structural admission clock and do not acquire the
topology lock; their prepared objects still use the same conservative transaction
settlement and cleanup rules described below.

Receipt hashing retains its existing canonical encoding and wire aliases. The
server deep-copies/freezes execution inputs and captures the admitted digest once,
before its first await or SQL lease. Preparation, name reallocation, locked receipt
lookup and receipt insertion reuse that capture. Working normalization uses a
separate copy when needed. Large archive/project text is not rehashed under the
topology lock, and caller mutations cannot change executed bytes after admission.
The browser also serializes the modifying request and snapshots its headers
before WebCrypto yields. Namespace recovery reuses its original serialized
request; structural recovery uses the captured digest only. Caller changes while
hashing or awaiting a response cannot change either request's admitted identity
or bytes. This avoids reserializing large namespace payloads during recovery;
it does not retry the modifying request or change receipt-hash semantics.
Generated names and prepared artifact IDs are not inputs to the request hash.
Recovery is observational, metadata-only, and never evidence that the old path
still exists. The client marks recovered results out-of-band and does not apply
their stale tree data or legacy path-only tab rebinding. An unknown outcome
queues an observational refresh but never another modifying request. Explicit
failures and confirmed commits remain distinct from an unavailable receipt.

`createPreparedRevisions` owns sequential immutable revision preparation for
project create/copy/upload, in-place and structural Save As, bundle
duplicate/import and reviewed dataset repair. Where an admission exists, it checks
before every new upload and tracks only successfully returned revision objects.
After inserting a revision in SQL,
the caller stages that exact object through the transaction hooks; a matching
project/bundle ID or recovered receipt is not proof this preparation was adopted.
A committed receipt recovered after concurrent preparation therefore leaves that
request's unused objects eligible for cleanup rather than leaking them.

The transaction runner reports `committed`, `rolled-back` or `unknown` only after
releasing/discarding its client. A failed COMMIT acknowledgement stays **unknown**
even if a later ROLLBACK command succeeds: COMMIT may already have taken effect.
Rollback hooks run only after a confirmed rollback with no attempted COMMIT;
otherwise even reference-aware deletion could race a still-pending commit.
The preparation scope queues known-unused objects only after confirmed settlement,
retains uncertain ones, and never opens a nested transaction or deletes objects
directly. Accepted uploads settle before scope closure; expiry stops the next
upload, not an accepted write. Cleanup and diagnostic failures do not change the
primary saved result/error. An adapter without settlement hooks is conservatively
unknown, never presumed rolled back. The production runner always supplies them.

This is bounded in-process ownership, not a durable upload journal. A process
crash or unavailable cleanup queue can leave orphaned objects; existing managed
reconciliation inventories them conservatively. No write is automatically replayed
to resolve uncertainty. Ordinary content-only saves retain their existing path,
conflict handling and lock scope while benefiting from the same retention rule.
The unused `importProjectBundleWithBackend` facade was removed; managed import
still uses its existing owner and routes, with unchanged portable formats.

Structural completion queues `useWorkflowLibraryTreeSync` through the existing
tree owner. Sidebar refresh does not depend on editor readiness. When available,
editor authority is captured before the fetch; otherwise the sidebar updates and
editor readiness later queues a fresh capture/read. Per-action callbacks settle
only from the fetch batch they preceded. One local completion queues one hint;
overlapping completions and remote events may coalesce reads without consuming
another action's callback. UI buttons settle after server acknowledgement, not
after indefinite editor retries. Refresh/bridge errors cannot reclassify a saved
operation as a failed write. Source lifetime/open intent and fresh identity guard
auto-open/expansion; a quiet ready-editor mutation needs no preliminary list fetch.
An earlier `editor-ready` handshake is not proof that its bridge is still usable.
If the bounded capture times out or rejects, the sidebar still reads current
server state and settles the queued mutation callbacks. Editor reconciliation
remains pending and retries with a new capture and tree read; it never applies
bindings using a missing context or replays the accepted mutation.
Legacy path-only move metadata keeps its title optional: a move with an unchanged
file name preserves the existing tab title; an actual rename supplies the new one.

All structural completion paths, including bundle upload/delete and unknown
outcomes, queue that same owner. `useWorkflowLibraryActionLifetime` fences only
transient UI effects: late results cannot close a newer modal, show an obsolete
error, expand a different selection or auto-open a copy after navigation. It does
not suppress an accepted write's reconciliation or exact-ID deleted-tab closure.
Managed creation auto-opens only the matching project from the fresh tree.
Expanded managed folders follow their immutable namespace IDs across moves and
renames; a replacement at the old path does not inherit expansion. Compatibility
folders retain path-based behavior. Recovered acknowledgements never rewrite
expansion before the authoritative read.

The real SQL gate covers a non-empty dataset copy, folder conversion, bundle
duplication, portable export/import and actual graph execution. It also covers
independent copy/upload name allocation, identical-UUID concurrency, collisions
followed by source/destination replacement or original-deadline expiry, bounded
name contention, and a real commit whose acknowledgement is lost.
Workspace tests cover hosted fork saves with current/switched/reopened tabs,
path replacement before hydration and a retained running source execution.
`workflow-namespace.test.ts` protects canonical hash semantics and stale recovered
results, including caller-object changes while a digest or response is pending.
`structural-receipts.test.ts` checks immutable capture/digest reuse with large
payloads, exact revision adoption, accepted-upload settlement, known rollback,
lost COMMIT/ROLLBACK acknowledgements, single application lock acquisition, and
cleanup/observer/logger failures without masking persistence outcomes. Bundle
source-conflict fixtures exercise the actual transaction runner rather than
assuming a thrown callback proves rollback. The managed integration suite also
preserves the folder-name rule that rejects `.rivet-project` destinations for folders.

Fixed receipt-hash vectors exercise the real operation owners for namespace
changes, project create/copy/upload, current and retained legacy bundle copies,
bundle import, Save As and reviewed ownership repair. They include the legacy
nested receipt, CRLF/Unicode text, optional defaults and null versus empty data.
The fixed values make an encoder or envelope change visible rather than comparing
two calls to the same encoder. They also check that a matching committed receipt
is recovered even after its admission deadline. Partial revision-upload coverage
verifies the factory queues its own exact keys once, and that an unavailable outbox
and logger cannot mask the original upload error.

Headless `workflow-tree-sync.spec.ts` verifies that creation updates the sidebar
while the editor is unavailable, followed by a new authority capture/read when
it becomes ready. `hosted-save-as.spec.ts` mounts the real workspace and
`HostedIOProvider` against disposable PostgreSQL/MinIO: a fork opens a second tab,
its next save updates the new identity, and the original revision stays intact.
The same journey covers a mixed-separator Save As path into an existing folder
and drops its committed response: receipt lookup recovers the new copy without
repeating the write or changing either previously saved project.
Run this source-host Save As check explicitly; the standard preview-based editor
CI selection does not include it.
The latter uses a source Vite host (like `desktop-project-bundle.spec.ts`), not the
compiled preview profile; it also exercises the actual bundle upload/delete
modals after target replacement, with committed and unknown acknowledgements.
Each case checks one modifying request, shared completion and no stale modal
closure. `explicit-bundles.spec.ts` checks an unknown managed deletion receipt:
the sidebar refreshes, while uncertainty is not converted into success or a
second write. This does not add a hosted Save As menu. To run it, start
the web workspace's `dev` command on an unused local port, set
`PLAYWRIGHT_BASE_URL` to that URL, `PLAYWRIGHT_HEADLESS=1` and
`PLAYWRIGHT_SLOW_MO=0`, then run:

```sh
yarn studio-server:ui:observe hosted-save-as.spec.ts
```

These checks do not qualify a deployed provider or apply the schema upgrade to
an existing installation. Schema-17 adoption still follows the documented
maintenance and recovery procedure; no audit or repair runs automatically.

The compatibility gate also runs `project-bundle.test.ts`,
`project-bundle-sqlite.test.ts` and `sqlite-workflow-backend.test.ts`, plus the
desktop `TauriIOProvider`, workspace-save and load-project suites. The filesystem
HTTP fixture distinguishes an unguarded import (428, refresh/admission required)
from an admitted import on an unsupported backend (409, managed storage required).
It must not weaken the admission guard to reach the old unsupported-backend
assertion. Ordinary filesystem/SQLite exports, range downloads, project saves,
moves and desktop provider behavior retain their compatibility coverage.

Local verification does not constitute a production audit, schema-17 adoption or
provider qualification. Production adoption and any reviewed historical repair
are separate authorized operations; the path-based hierarchy remains deliberate
design debt.

### Existing dataset-ownership audit and reviewed repair

Fixing future copies does not silently rewrite historical artifacts. The bounded
read-only audit pages over current drafts and currently served snapshots. It
returns project/revision IDs, artifact keys/hashes and mismatch counts, never
dataset rows, project text or credentials. Run it only against an explicitly
approved installation (production inspection requires separate authorization):

```sh
yarn node packages/studio-server-api/dist/studio-server-api/src/scripts/audit-dataset-ownership.js --read-only
```

Optional positional arguments are `afterRevisionId` and page size (1–100; default
50). Use `nextCursor` for another bounded page. Its PostgreSQL connections default
to read-only; no maintenance owner, migration or repair is started.

`repairManagedDatasetOwnership` is an internal, explicitly reviewed primitive,
not an HTTP route, general repair UI or automatic migration. Admission pins the
target project/draft, project-content hash and dataset key/hash. A reviewed source
revision must belong to the stated source project and contain the exact inherited
sidecar. A mismatch alone is not provenance. Newer edits, altered artifacts or
ambiguous owners block repair. It prepares a new forward draft outside SQL, then
rechecks metadata under the topology lease and records its receipt atomically.
Old/published revisions remain immutable; republishing is a separate action.

## Portable project bundles

Studio Server's explicit bundle-folder **Download bundle** action exports every
saved member, including disconnected members, subfolder/empty-folder metadata and
the recursive external dependency closure as a ZIP. Ordinary **Download project** and
published-history downloads retain their single-file contract. Closing the bundle
dialog does not cancel export, activate a project, refresh the tree or discard edits.

Projects and ordinary folders do not offer **Download bundle**. A bundle folder
uses the existing two downward arrows, with the right arrow slightly lower.
Project menus retain the single downward arrow for **Download project**.
Icons are decorative; menu labels provide accessible names. The
bundle dialog title is **Download bundle "\<bundle name>"**. Long names wrap to
at most two lines, with the complete title available on hover and to assistive
technology.
The dialog always retains the same version choices and **Download bundle**
button, including after a successful download or a failed attempt. It does not
show a preparation screen, ready summary, or separate prepare/retry/cancel actions.
Version controls sit directly in the body without an enclosing card or repeated
bundle-name heading. The footer places **Includes bundle members and dependencies
outside the bundle.** beside the download button, wrapping above it on narrow
screens. The body alone scrolls, keeping the title, close control and footer
visible on short viewports.

The choices are **Saved latest** (the default) and **Published if available (saved
latest if no published version)**. Published selects a snapshot separately for
each project in the bundle and its dependency closure, falling back only when
that project has no publication. A broken or unreadable publication still fails
the export. The segmented control fits its contents rather than stretching
across the modal, and its longer label wraps within narrow screens.
The single-project version chooser retains its **Download** title and version
buttons; `workflow-project-version-modal.spec.ts` exercises that separate flow.

Each click on **Download bundle** captures fresh saved content using the chosen
version policy. The system disposes any previous job, creates the replacement,
and follows its authenticated archive link when ready. The button retains its
label with a decorative spinner while work is pending; the button and version
choices are temporarily disabled. Reduced-motion preferences disable rotation.
After downloading, both choices and the same button remain available, so another
click can capture newly saved changes or a different version policy.
An error appears beside the existing controls. Retrying also uses **Download
bundle**, including after a failed status read. Closing clears the pending
automatic download without cancelling work already requested. Reopening or
reloading a completed job does not automatically download it.

Cleanup must be confirmed by HTTP 204, or HTTP 404 when the previous job is already
absent, before a replacement POST. Other responses, including HTTP 200 HTML and
HTTP 202 JSON, retain the previous identity and report an error. A later explicit
Download click retries cleanup; uncertain starts are never replayed automatically.
The old archive remains owned until the next click, preserving the server's
active-reader protections. Downloads use a hidden native anchor rather than
buffering the archive as a blob, retaining streaming, range requests and browser
download handling.

Job status includes optional durable `versionPolicy`. Reopening a new-format job
restores its actual choice, but a delayed status read cannot overwrite a choice
the user has edited. The session-storage key is the explicit bundle ID, not a
project's metadata ID. The client reserves the new job ID before POST so a lost
acknowledgement can be reconciled by exact identity. Status responses and polling
errors are fenced by that identity, preventing late replies from an old job from
overwriting the replacement. Adopting a replacement ID also clears the old status
and error together. This includes a reopened modal that observed the previous
archive disappear while cleanup acknowledgement was still pending; that error
must not persist through the new job's normal pre-admission 404. The old ID is
replaced directly after confirmed cleanup, without an intermediate empty identity.
Late start acknowledgements cannot regress packaging
back to collection or replace a terminal result with active progress.

One synchronous request owner per bundle spans cleanup and start admission,
including modal closure or switching to another bundle. A replacement modal
follows the same reserved ID if cleanup finishes after the original instance
unmounts. Buttons remain disabled until that request settles, even when a terminal
status has already stopped polling. Request tracking is page-local and subscribes
the modal to settlement; it is not persisted job state. Rapid repeated clicks
cannot admit competing DELETE/POST operations.

Requests retain their 20-second timeout. Active work is polled one second after
the previous read completes; failed reads retry after five seconds. A 404 during
an unacknowledged start may precede server admission and is retried without a
warning. Missing or expired jobs reopened later still report their genuine error.
A newer start acknowledgement supersedes an older polling failure, while polling
can reconcile a lost start acknowledgement but cannot erase a cleanup failure.
The shared API parser retains HTTP status and gateway guidance without displaying
HTML bodies or malformed structured error values.

Start acknowledgements and status reads share a validator: replies must match the
requested ID and contain a known phase, non-negative integer counts, valid expiry
and correctly typed optional policy/error/archive fields. The phase map covers
the shared union at compile time. Unknown extra fields are tolerated and older
replies may omit `versionPolicy`. Malformed status never replaces the last
validated job or its reserved ID and never initiates another POST automatically.

The real-export browser journey downloads and executes original, edited, published
and repaired ZIPs through the same Download button. It checks unchanged form
structure after success and failure, fresh contents, restored policy after reload,
lost acknowledgements, failed cleanup, long names and narrow layouts. Controlled
cases cover malformed replies at both polling cadences, rejected admission,
duplicate clicks, stale acknowledgements, edited version preservation, and modal
closure or replacement during cleanup/start. Failed cleanup admits no new POST;
closing or switching does not arm an unexpected download on reopening. The cleanup
cases also hold replacement admission and verify that an error about the old job
is cleared before the new job returns a successful status.

## Ownership and snapshots

### Uploading bundles into the workflow library

The folder context menu offers **Upload bundle** beside **Upload project**, including
at the library root. `BundleTransferIcon` renders the existing staggered downward
arrows for download and their upward counterparts for upload. Both paths retain
accessible menu labels and the shared dark modal styling, including the existing
spaced, non-scrolling footer and button styles rather than new upload-specific CSS.

`WorkflowBundleUploadModal` captures the destination folder and prevents duplicate
submission or closing during an accepted upload. `projectBundleUpload.ts` reads a
directory selection or ZIP with `fflate` streaming decompression; it never extracts
archive paths to disk. One optional wrapper directory is stripped. macOS
`__MACOSX` and `.DS_Store` entries are ignored. Traversal, duplicate paths, multiple
manifests, files outside the wrapper and invalid UTF-8 are rejected.

Upload limits are 64 MiB compressed ZIP size,
64 MiB total actual decoded file contents, 514 meaningful files (up to 256 projects
with sidecars, manifest and README), 1 MiB manifest, and the existing 100 MiB JSON
control-plane request limit. New container exports enforce these same round-trip
limits (including manifest/README and JSON escaping) before exposing a ready ZIP;
edits may still grow an extracted bundle past those limits. Legacy programmatic
project-closure exports retain their configurable larger limits. Actual decoded sizes are checked independently of ZIP
headers; directory entries and ignored metadata also have a bounded entry count.

Authenticated `POST /api/workflows/project-bundles/import` requires
`X-Rivet-Bundle-Intent: 1` and rejects cross-site intent before parsing the body.
`project-bundle-import.ts` validates the complete manifest, project identities,
datasets, dependency closure and saved graph boundaries using the existing Core
bundle validators. Undeclared files and missing active dependencies are rejected.
Dataset and row identities must be unique within their respective project/dataset;
optional row embeddings contain only finite numbers. Directory uploads enforce
the same meaningful-file limit as ZIPs before reading excess files.
Parsed private dataset objects are reused for ID remapping and serialization;
import does not parse the same large sidecar twice.
Legacy bundles containing multiple versions of the same project require re-export
with one bundle-wide version selection; import never arbitrarily picks a version.

Preparation gives each project a fresh metadata ID, retaining graph/node/port IDs,
wires and attached data. It remaps cross-project Subgraphs (including prefab source
nodes and saved node variants), legacy references/aliases and dataset ownership to the new group; obsolete
path hints are removed. Subgraph version bindings become `latest`, since imported
snapshots are ordinary unpublished editable drafts, not new published endpoints.
Exports intentionally omit dependencies used only by disabled nodes, unused
prefabs, or inactive variants. Import preserves those uncaptured authored bindings
without treating them as active dependencies or silently retargeting them.
Enabling such a configuration may require selecting its target or supplying that
project. Bindings to projects that are captured are remapped even in inactive
configurations. Active dependency validation still occurs before any mutation.
Core's `ChartNode.variants` data is `unknown`, even for typed Subgraph/alias nodes.
Import narrows each current/variant configuration to a non-array object and checks
the target ID is a string before remapping. Unfinished inactive payloads are kept,
not cast to provider/node-specific data or used to invent dependencies. Qualification
must rebuild Core/Node declarations before compiling the API and its tests; stale
local declarations are not evidence of clean-container compilation. The API Docker
builder performs this dependency-first build with the supported Node 24 toolchain.
Project names are sanitized and made unique within each logical folder. A fresh
`<bundle name> <suffix>` explicit folder preserves declared member subfolders,
including empty folders. External dependency snapshots are copied into a separate
ordinary neighboring `<bundle name> <suffix> dependencies` folder; their references
are remapped to those new snapshots without expanding bundle membership. Desktop
retains each artifact's member/dependency role for debugger and live display grouping.
Legacy archives keep the `<root title> bundle <suffix>` naming. The new bundle is
expanded after success, and announced through the existing tree-change mechanism.
Existing projects are never overwritten. Ordinary move/rename operations work
after import because references bind to stable project IDs, not folder paths.

The supported PostgreSQL/S3 deployments use `managed/bundle-import.ts`: immutable
artifacts are prepared before one SQL transaction creates the folder and entire
project group. The destination parent is locked and rechecked before insertion.
Managed empty-folder deletion locks that folder before checking its children, so
an overlapping import cannot leave its group under a deleted parent. Folder moves
retain the existing PostgreSQL function's lock-before-traversal contract.
Failures roll back all metadata; unused artifacts go through the existing
reference-aware deletion outbox, including uncertain commit outcomes. No automatic
write retry occurs. A lost response can mean a committed import: refresh the tree
before manually retrying, since another upload creates a separate group. Historical
filesystem/SQLite compatibility backends return 409 rather than attempting a
non-atomic multi-project import. Upload does not execute nodes, install plugins,
transfer credentials, or import server settings/publication history.

Verification owners: `project-bundle-import.test.ts` covers preparation/remapping
and rejected input; web `project-bundle-upload.test.ts` covers directory/ZIP limits;
`project-bundle-upload.spec.ts` covers both browser pickers, destination expansion,
the icon, and explicit same-file retry after a failed response without partial tree
updates. The real PostgreSQL/MinIO async integration includes a second-row
rollback, empty-folder deletion waiting for an imported child, import of an
exported bundle, moving its dependency and executing the
imported root with preserved datasets. Its test-owned recordings are removed
through the normal recording API before later recording contracts run.

### Export and local execution ownership

- Core owns the versioned `ProjectBundleManifest`, validation, prefab-aware
  dependency enumeration and target-graph validation in `ProjectBundle.ts`.
  Missing-graph errors identify the caller project, graph and Subgraph
  node (including its searchable ID), plus the target project and graph. Export and
  portable-load checks show the actual selected target version, including bundle-wide
  version overrides. Missing display names fall back to saved IDs. These deliberate
  diagnostics do not include raw storage exceptions or server paths.
  Invalid Subgraph versions, unselected projects, unresolved Library instances and
  missing portable target bindings retain the same caller location. Library errors
  point to the graph-local instance ID, not the Library definition's source node.
- API `routes/workflows/project-bundle.ts` collects all graphs, not only Main.
  It reuses the execution snapshot resolver for filesystem, SQLite and managed
  storage, including the datasets belonging to the selected revision. Raw project
  bytes, project/graph/node IDs and attached data are preserved; no graph flattening
  or reference rewriting is performed.
- The dialog selects **Published** or **Saved latest** for the entire closure,
  exporting one artifact per project. Published falls back to saved latest only
  for projects with no publication. Both latest/published Subgraph bindings and
  legacy reference bindings resolve to that project's selected artifact. Authored
  Subgraph version settings are not rewritten; the selection overrides them only
  inside the bundle. Saved port snapshots do not block export when the selected
  graph changes its inputs or outputs. Stale hint paths are not export authority.
- API clients omitting `versionPolicy` retain the legacy per-call selection:
  `(projectId, latest|published)` artifacts and published-first legacy references.
- Every captured source is re-read once after the ZIP closes, before publication. A changed
  project, dataset, selected version or source revision rejects publication; this
  live-source consistency barrier does not checksum editable extracted files.
  An export is not a transaction spanning
  databases, but it never knowingly publishes a mixed, changed capture.
- Node `loadProjectBundle` validates the extracted manifest, contained real paths,
  actual file resource limits, identities and target graphs before
  processor creation. Each processor receives separate mutable project clones and
  in-memory dataset providers per artifact. Legacy references and versioned calls
  resolve only through the manifest; there is no server lookup or filename guessing.
- The additive `ProjectReferenceLoader.getDatasetProvider(project)` hook gives
  referenced-graph aliases the referenced snapshot's datasets. The bundle supplies
  a provider even for an empty snapshot; it must not inherit root datasets. Existing
  custom loaders without this hook keep their previous caller-provider behavior.
- Cycle checks use graph calls, including same-project hops, rather than project
  membership. `A/main → B/main → A/helper` is valid; a recursive graph-call
  component containing a cross-project call is rejected. Ordinary local recursion
  retains the existing runtime contract. Legacy alias edges participate in this
  analysis without newly prohibiting legacy-only cycles. Missing alias graphs and
  unresolved library instances are rejected before execution.

The archive contains `rivet-bundle.json`, `README.txt`, and opaque numbered
`projects/*.rivet-project` / optional `.rivet-data` artifacts. Schema
version is 1; loader capability is 4 for explicit membership and 3 for older
bundle-wide version selection. `exportingRuntimeVersion` records the installed Node
runtime version independently of the loader capability. Bundles are not a trust boundary:
executing a bundle can execute its Code nodes and network requests.
The generated `README.txt` describes the actual bundle-wide policy; legacy API
exports retain the authored per-call version explanation. Keep the user guide's
Working with Projects, Subgraphs and Node `loadProjectBundle` reference aligned
with these version, editable-file and desktop execution contracts.

### Editable extracted files and compatibility

Extracted project and dataset files may be edited without updating the manifest.
New manifests contain only `path` in each file descriptor; per-file checksums and
export-time lengths are no longer calculated or enforced. The loader accepts old
capability-1 bundles too, ignoring their legacy `bytes`/`sha256` fields, including
stale values. New UI exports declare `requiredLoaderVersion: 4`, `workspace` and
`versionPolicy: latest|published`. Capability 4 requires both metadata fields;
capabilities 3 and 4 require that policy and reject
duplicate project identities. Latest policy rejects published artifacts. Older loaders
fail with an upgrade instruction rather than misinterpreting the new descriptors.

`workspace` carries the logical bundle name, relative subfolders and a
`{projectId, relativePath}` record for every member. Other artifacts are external
dependency snapshots. Core validates unique identities/locations, safe relative
paths, existing parent folders and a member initial selection. Physical artifact
paths remain opaque and contained; no native extraction or arbitrary path writes
are added. Every capability-4 artifact declares a dataset sidecar, including an
empty one, so Desktop can add its first dataset without editing the manifest.
Use an updated Desktop build supporting capability 4. Extract the entire ZIP and
open `rivet-bundle.json`, edit/save existing projects, then upload the folder or a
new ZIP. Import ignores stale legacy checksums but validates the current files.
It creates a separate unpublished bundle; it is not synchronization or merge-back.

Authenticated `POST /api/workflows/project-bundles/container` accepts
`{bundleId, version: latest|published, requestId}` and requires the existing intent
header. It seeds the shared collector with all members, rechecks the topology and
selected-revision fingerprint before publication, and uses existing job status,
cancel, shared-archive and download routes. An empty bundle cannot be exported.
The older project-closure POST remains compatible for API callers, but has no UI
menu action. The new managed round-trip contract runs inside `test:async-managed`:
real ZIP/Node loading, edit/save equivalent files, public HTTP import, empty and
nested folders, disconnected members, external dependency separation, new dataset
ownership, execution and source preservation. `desktop-project-bundle.spec.ts`
exercises the actual Desktop IO adapter and editor with owned native replies;
native reader containment is covered separately by Rust tests.

File limits (64 MiB per artifact, the configured total budget, and 1 MiB for the
manifest) use actual sizes before allocation, with bounded reads detecting growth
or truncation during loading. Path containment, identities, version bindings,
plugins, dependency closure, cycles and target-graph validation still apply.
External Subgraphs use the current inputs, outputs and types of the selected
graph, without a changed-port warning or reselection step. Renaming or changing
the type of an existing Graph Input/Output preserves its caller wire ID. Removed
ports disappear and their connections follow the editor's ordinary pruning rules;
recreating a port with the same name adopts the replacement. A new port reusing a
renamed port's old name gets a separate stable ID, keeping existing wires and
defaults attached to the original port. While a preview is unavailable, the saved
port snapshot remains visible and cannot authorize pruning. Version selection,
missing-graph errors and ordinary execution/type checks remain in effect.
Name-based default lookup cannot reuse a different or removed input's saved
default when a surviving input adopts that name. Defaults explicitly stored for
the surviving port and unambiguous current-name defaults remain supported.
Connecting or rewiring a recreated same-name port records its current node
identity in the same undoable command, so later renames retain the new connection.
Named graph outputs and their retained wire aliases take precedence over run
statistics such as cost and duration, including when an output has no value.

Regression coverage: `SubGraphNode.boundary.test.ts`, the cross-project cases in
`GraphProcessor.asyncBranches.test.ts`, `SubGraphNode.outputProjection.test.ts`, `connectionBoundaryCommands.test.ts`,
`connectionValidation.test.ts`, `project-bundle.test.ts` and the headless
`cross-project-subgraph-loading.spec.ts`/`subgraph-output-pruning.spec.ts` journeys.
Build Core with `yarn workspace @valerypopoff/rivet2-core build:esm` before running
the App tests, which consume its generated exports. Also run
`yarn workspace @valerypopoff/rivet-app build` before publishing: its TypeScript
step checks test sources that `tsx --test` executes without type-checking.
Run `yarn test:style` as well. The merge implementation's ten shared-contract
and HTTP-error dependencies are reviewed as exact source/specifier entries in
`scripts/checks/import-boundary-debt.json`, following the existing source/compiled
shared-contract layout. New, removed or duplicate entries still fail the guard.
Run the browser journeys with
`PLAYWRIGHT_HEADLESS=1` and `PLAYWRIGHT_SLOW_MO=0` through
`yarn studio-server:ui:observe`. Finish source edits and formatting before starting
them so Vite reloads do not interrupt navigation or connection gestures.

`loadProjectBundle` captures current disk contents once. Processors made from that
loaded bundle use isolated in-memory copies. Call it again after editing files to
use the edits; existing processors do not hot-reload. Export revision labels are
provenance, not checksums or proof that an extracted file is unchanged.

### Desktop opening and execution

Extract the ZIP first. Desktop Open accepts `rivet-bundle.json`, opens every
declared project in its own tab and selects the root. `.rivet-project`
files and JSON manifests share the default native Open filter. The file-type
dropdown also offers explicit **Rivet Bundle (rivet-bundle.json)** (`*.json`) and
**Rivet Project** (`*.rivet-project`) filters. Only bundle manifests are accepted
as bundles; the JSON filter does not turn arbitrary JSON into a project. Save
remains project-only, and bundle opens resolve the actual project save path,
not the manifest path.
Native adapter tests exercise the dialog IPC options and selected-manifest load,
not just the path-based loader; Playwright covers the editor's Open menu path.
Actual `.rivet-project` paths are used for saves, tabs and recent files. Existing tabs from the same
paths keep their unsaved edits and datasets; conflicting open project identities
fail before importing. New inactive members import datasets without activating
their provider and merge their Evaluation library entries. Workspace opening uses
the same guarded owner for file-picker and path-based opens, including when the
root is already open. Reusing activation does not start a competing intent.
Closing, moving or rebinding a member during deferred dataset import invalidates
the open before any new tabs are registered. Parsed member datasets are imported directly,
without rescanning the snapshot map for each member.
Opening any declared project directly inside the bundle's `projects/` folder
discovers the sibling manifest and opens only that member as the entry point.
Legacy mixed-version bundles still execute through the public Node loader or
individual-member opening. Opening their manifest as a desktop workspace rejects
duplicate project IDs, with guidance to re-export using the global version choice.
Discovery does not walk arbitrary ancestors or guess dependencies from filenames.
Once Open has established membership, tab activation/restoration, Browser/Node
runs, Evaluation trials and editor reference reloads capture the tab's `bundleManifestPath` and pass it
back to the native reader. The remembered manifest is authoritative: rediscovery
from the file's parent would lose membership for valid nested paths and silently
drop the Subgraph loader. Explicit reads validate both permitted paths, canonical
containment and declared membership, including on Windows.
Missing, moved or invalid remembered manifests fail preparation with a visible
error; they never downgrade to standalone execution. Individual-member opens
retain the same membership metadata as manifest workspace opens.

Reference reloads use the same explicit-binding reader as execution. In particular,
an entry under `projects/nested/` cannot rediscover its manifest from its immediate
parent: using that discovery path would leave external Subgraph previews missing
even though the run loader still has the correct bundle. The desktop bundle
Playwright regression verifies a bound reference read before execution starts.

Reopening an already-open individual member still registers its manifest, without
re-importing datasets or replacing live edits. If its saved baseline needs recovery,
the validated Open supplies that manifest to the guarded disk read before membership
is committed. Tab restoration also fences on manifest identity, not only file path:
a late read from an old binding cannot populate the new binding's baseline or cache.

An existing malformed manifest or undeclared member is an error, not a silent
fallback to standalone execution. Moving a project outside the bundle removes
automatic discovery for fresh opens; existing bound tabs fail rather than
silently losing dependencies. Move the complete extracted directory and reopen
its manifest to retain bindings.

Both Browser mode and the standalone desktop Node executor support live runs and
Evaluations. The current entry project/graph and its active editor datasets override
its disk snapshot, including unsaved edits. Dependencies are reread from disk for
each run, with separate latest/published artifact and dataset identities. Unsaved
edits in another open dependency tab must be saved before running the caller.
Each run gets isolated dependency projects and datasets; mutations do not leak
into another run or another version of the same project.
Root runs project live dependency node/graph events into matching bundle tabs,
including inactive tabs, in Browser, desktop Node and hosted Node editor mode.
The [execution-routing refactoring plan](./execution-routing-refactoring-plan.md)
consolidates identity, admission, lifetime and display-state ownership around this
behavior. Its shared binding/admission/canonical-store implementation is described
in [Execution coordination](../EXECUTION-COORDINATION.md); existing command and
recording ownership remains unchanged.
The dated [functional baseline](../EXECUTION-ROUTING-BEHAVIOR-BASELINE.md) is the
pre-refactor comparison guide: stable behavior IDs, control ownership, lifecycle,
playback/snapshot rules, mode-specific differences and test/evidence mapping.
The display router uses the same explicit membership key as bundle Remote Debugger:
server-qualified `hostedBundleKey` for Server tabs, or the portable manifest binding
for desktop tabs. Explicit hosted detachment never falls back to a desktop hint.
Both internal executor targets participate; this does not connect Remote Debugger
or execute another root run. A dependency tab's own active run or loaded recording
keeps its display instead of being overwritten by passive child events.
For ordinary editor runs, each dependency canvas shows only the newest displayed
root's executions. Starting A again clears B's previous A-run evidence even when
the new run skips B. Multiple B invocations within one A run remain selectable;
separate A runs do not accumulate in B's **Execution n/N** selector. The same
rule applies with B active or inactive, using hosted or desktop bundle bindings.
Other sources' displays and independent run/playback/debugger owners retain their
existing protection. Superseded late events cannot restore cleared history.
This is display-only: recording retention, source execution, cost accounting and
the bounded historical Run Activity journal remain independent. An older run's
cancellation still settles its retained activity as aborted without replacing the
latest run's canvas. See
[execution coordination](../EXECUTION-COORDINATION.md#latest-root-local-dependency-display)
for ownership, cleanup and regression contracts.
Root completion and source disposal retire admission before notifying display
subscribers. A synchronous late child cannot acquire a dependency display during
settlement, and cleanup cannot erase a fresh admission created by a callback.
A conflicting receiver (own run, recording or Remote Debugger observation) stays
excluded for that entire root run, even if its own execution ends, its recording
is unloaded or its observer disconnects midway. The next independent run can
be observed normally; late node completions never join a partial child history.
Active and inactive projections use `updateOpenProjectExecutionSnapshot`, the same
closed-tab/delta-restore boundary used by remote observation. Reference effects
run once and unchanged display atoms are not redundantly restored.
Synchronous subscriptions to display-ownership atoms also retain brief conflicts
that start and finish between two child events, such as during a long provider wait.
This includes conflicts before the first dependency event: initial receiver
admission checks every eligible tab, and subscriptions protect those tabs even
before the caller reaches them. A newly finished independent run or recording
must not be replaced by a caller that was already in flight.
These subscriptions only update transient admission metadata; they do not execute
work, rewrite project state or acquire run controls.
Each run captures its eligible opened tabs, file paths and explicit bundle key.
Closing/reopening, rebinding or leaving/rejoining a bundle permanently excludes
that tab from the old run, even when the change happens between events. A source
binding change closes its old passive projection too; execution itself is unchanged.
Newly opened members wait for the next run instead of acquiring partial history.
Only the entry project's root start/graph-start can establish an observation,
never a child start or a late node completion. Root graph-finish/error metadata
releases the routing record: Browser `done`/`error` events omit execution identity
and cannot do that cleanup themselves.
An identified root terminal closes this passive projection; subsequent child
events cannot resurrect it, including child starts arriving during error unwinding.
Live routing records are not subject to an arbitrary 32-root eviction limit:
concurrent or completed roots must not erase another root's existing display fences.
The hosted Subgraph browser matrix opens the sibling before running the caller,
switches to its outputs while the caller remains active, then returns to the caller.
It repeats this through real single-host and HA-style hosted Node sessions. The
desktop bundle matrix covers the same tab projection through Browser execution.
Nested A → B → C routing, intra-project ancestry, active/inactive tabs, replay,
independent run/playback ownership and explicit detachment are hook regressions.
Local verification: `artifacts/bundle-local-tabs-unit.log` contains 117 passing
focused regressions, and `bundle-local-tabs-final-ui.log` contains the three
passing desktop Browser/single-host Node/replicated Node browser checks. App
type-checking and API fixture compilation pass separately. The hosted browser
fixture forwards only root `/api/` paths, never Vite filesystem module URLs that
contain an `api` directory. This is local editor/protocol evidence, not a desktop
binary release or a production deployment.
Follow-up review: `bundle-routing-review-unit.log` records 129 passing focused
regressions, including 12 initial/mid-run display-ownership conflicts across active
and inactive tabs. `bundle-routing-review-ui.log` records 15 passing headless
desktop, hosted and bundle Remote Debugger checks, including source reopen,
membership changes, mixed versions and HA replay completion/failure/shared stop.
Type-check and focused lint pass in `bundle-routing-review-types.log` and
`bundle-routing-review-lint.log`. The failed pre-fix conflict regressions remain
separate `bundle-routing-review-*-red.log` evidence.
The lifetime follow-up adds seven reproduced regressions for receiver/source
reopening, file rebinding, membership round-trips, newly opened receivers and
completed Browser-root cleanup (`bundle-routing-lifetime-red.log`). The focused
suite passes 136 checks in `bundle-routing-lifetime-unit.log`; type/lint and the
API fixture compilation are recorded under the same artifact prefix. The hosted
UI fixture holds a real child call open, closes/reopens its receiving tab, confirms
old output is excluded and then confirms the next independent run displays normally.
All five selected desktop/hosted/Remote Debugger UI checks pass in
`bundle-routing-lifetime-ui.log`, including both single-host and replicated hosted
close/reopen cases. No production services or paid provider rehearsal were used.
The admission follow-up reproduces 17 failures before the fix, including initial
conflicts that finish before the first child event, conflicts appearing and
disappearing during that wait, concurrent-root eviction and late child starts
after each identified root terminal (`bundle-routing-admission-red.log`). The
focused suite now passes 149 checks in `bundle-routing-admission-unit.log`,
including both blocked and eligible receivers under concurrent-root pressure.
The hook fixtures explicitly send the real entry-root start before child events;
child-only synthetic histories must not grant new display admission.
The later test-only audit moves local policy cases into
`packages/app/src/hooks/useBundleExecutionRouting.test.tsx`, retaining two real
workspace tab-activation integrations in `useLoadProject.test.tsx`. Independent
guard/positive-control cases replace assertions masked by an earlier conflict;
paired blocked/eligible siblings strengthen pressure checks. See the functional
baseline's test-consolidation section for coverage mapping and mutation receipts.
All five selected desktop/hosted/Remote Debugger headless checks pass in
`bundle-routing-admission-ui-final.log`. Type-checking and focused lint pass in
`bundle-routing-admission-types.log` and `bundle-routing-admission-lint.log`.
The initial UI attempts failed at local sandbox/browser or source-module access,
not at a product assertion; the final run uses the same loopback fixtures outside
the Windows sandbox. Disposable hosted fixture containers were verified absent.
Core event metadata
identifies the actual owning project. This is a display projection: run controls,
cancellation, user-input prompts, recording and terminal errors remain entry-owned.
Cross-project graph entries are rebased for the dependency's graph view; nested
graphs within that project retain their parent identity. Replay events and unrelated
open projects are excluded. Display observer errors cannot fail the processor.
The desktop entry datasets are also captured at Run time and isolated per run
(or per Evaluation trial). Switching tabs cannot redirect a pending/running
bundle to the new tab's dataset provider. Dataset writes inside a bundle run
remain run-local; they do not modify the editor's datasets or extracted files.

Browser run preparation owns an abort controller before asynchronous bundle reads
begin, so repeated Run clicks cannot start duplicate work. Abort or closing the
entry tab prevents late reads from starting execution. The desktop Node executor
also acknowledges cancellation during bundle preparation and checks it before
starting the processor; subsequent runs remain usable. The public Node loader
accepts an optional `signal: AbortSignal`. The executor passes its preparation
signal to it, stopping further reads/parsing between filesystem awaits and closing
the current handle on cancellation. A pre-cancelled load performs no filesystem IO.
The Browser run reservation remains owned until processor completion, including
runs returning outputs early. Bundle/preparation failures show an error toast even
when no processor start/error event was emitted. Cancellation is checked after
asynchronous environment preparation in both ordinary runs and Evaluations, so a
late completion cannot start a cancelled run.

Opening checks manifest structure, project identities and membership, but allows
stale graph interfaces to be repaired in the editor. Execution then checks the
complete closure, cycle rules and saved wire boundaries against the visible entry.
`createProjectBundleRuntime` owns this shared browser/Node resolution contract;
Node's `createExecutionContext` and loader `entry` override use the same boundary.
Package plugins still require normal local installation; a manifest cannot grant
permission to install or execute a new plugin automatically.

Tauri's `read_project_bundle` reads on a blocking worker, validates the selected
file's existing scope and grants access only to contained declared files. Reads
are bounded at 1 MiB for the manifest, 64 MiB per artifact and 512 MiB total;
traversal, escaping symlinks and size changes fail clearly. Valid UTF-8 text is
required by both native and Node readers; an initial UTF-8 BOM in the manifest is
accepted by both (for compatibility with Windows text editors). Invalid UTF-8
remains an error. The Node reader opens
the contained canonical path rather than re-following the original symlink alias.
Node mode sends the manifest location, artifact ID and captured entry datasets
over the desktop executor protocol, not dependency bodies. The app and executor
must be updated together; a bundle request missing its entry dataset snapshot is
rejected instead of borrowing whichever tab is now selected.
A hosted/authenticated executor refuses local bundle locations
by default. External-debugger mode is unsupported for desktop bundle resolution
and reports an actionable error; Studio Server retains its server-owned loaders.

Ordinary saves edit the selected project and its neighboring data sidecar, never
the manifest itself. Dependency/version bindings are not rewritten automatically:
adding new projects or dataset sidecars to a previously data-free artifact requires
updating the manifest or exporting a new bundle. Existing declared data sidecars
should keep their standard neighboring `.rivet-data` location.

Server export still checks source consistency while collecting and before
publishing the ZIP, and retains the archive hash/ETag for resumable downloads.
Storage artifact integrity, backups and migration certification are unchanged;
none of these checks restrict editing extracted bundle files.

## Job and download lifecycle

### Storage-backend contract

The serving backend, not the presence of a project path on the VM, selects the
source reader. Bundle preparation uses the same saved-version resolver as execution:

| Source setup            | Project and dataset snapshot authority                                                          | Downloadable ZIP                 |
| ----------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------- |
| Legacy VM files         | Saved project/sidecar files or the selected published snapshot, under the filesystem read fence | Private API disk scratch         |
| Local SQLite            | Catalog-selected immutable local artifacts; virtual project paths need not exist as files       | Private API disk scratch         |
| S3 + managed PostgreSQL | PostgreSQL selects the revision; S3 supplies that revision's project and matching dataset blobs | Private control-API disk scratch |

Managed mode never reconstructs project files in the legacy workflows directory
or hands the browser an S3 object URL. Authenticated ZIP download and Range resume
are identical across the three setups, independent of bucket prefixes or virtual
project paths. UI **Published**/**Saved latest** applies to every project and its
matching datasets. Legacy clients without a policy retain per-call versions and
separate datasets. Source changes reject publication.

All setups still require writable export scratch and enough space for compressed
output plus headroom. Managed source storage does not eliminate that requirement.
Compose supplies the same disk volume for local and managed VM deployments; Helm
routes `/api/*` to the singleton control backend with its dedicated export volume.
Custom launchers must provide private writable scratch. Source credentials and
database connection/SSL configuration remain the normal storage prerequisites;
export creates neither database migrations nor new bucket permissions.

### HTTP and lifecycle

Authenticated API routes under `/api/workflows/project-bundles` are:

- `POST /` with `{relativePath, version: live|published, versionPolicy?: latest|published, requestId?: UUID}` returns
  202 promptly. The client creates and remembers the UUID before POST, allowing
  progress recovery after a lost acknowledgement.
  The UI always sends `versionPolicy`; `version` remains the backward-compatible
  root selector for older clients. With a policy the root also follows the policy.
- `GET /:id` reports collecting, packaging, ready, failed, cancelled or interrupted.
- `GET /:id/download` serves a ready immutable ZIP with a strong archive-hash ETag,
  Range/If-Range support, attachment disposition and no-store headers.
- `DELETE /:id` requires `X-Rivet-Bundle-Intent: 1` and cancels/disposes the export.

Only one export prepares at a time, including writer drain and journal publication. Terminal
status and download acknowledgement wait for that preparation owner to settle:
observing failure guarantees its packaging slot is released before retry, and a
ready archive is not exposed before a failed final journal write can revoke readiness.
Expiry and cancellation use one serialized removal owner;
failed deletions remain tracked for disk accounting and are retried instead of
orphaning archives. Failed archive removal also blocks further preparation until
cleanup succeeds, while leased downloads may finish. Cancellation denies new
downloads before removing scratch and protects its journal update from concurrent
cleanup. Concurrent cancellation requests share one operation and journal write;
atomic journal writes use unique temporary files. This avoids both temporary-file
collisions and concurrent journal replacement on Windows, without filesystem retries.
Failed journal replacement removes its attempt-owned temporary file without
altering the previous journal. If removal also fails, ordinary owned-directory
cleanup remains responsible for it. Scratch initialization is shared by concurrent
requests, but a failed attempt is not cached permanently: repair the mount or
permissions and retry without restarting the API. A disposed manager never retries
initialization through preparation.
A 30-minute deadline cancels stalled preparation;
late non-abortable reads cannot publish. On API restart, unfinished journaled jobs
become interrupted. Restart reconciliation removes legacy staging trees and partial
archives even for ready jobs, preserves only durably published ready ZIPs, and
keeps cleanup failures tracked/blocking until removal succeeds. Private scratch is
reconciled before admitting another export: a ready ZIP must still be a regular,
non-symlink file of the journaled size. Missing/truncated archives become failed
and unavailable for download. Archive bytes/hash are cleared only after all owned
archive cleanup succeeds, so interrupted jobs neither consume phantom budget nor
hide files that could not be removed. The same file validation is used on download.
Private scratch is installation-scoped beneath `RIVET_PROJECT_BUNDLE_SCRATCH_ROOT`,
with restricted creation modes. The root must be absolute; a hash of the workflows root keeps
installations sharing a base separate and stable across restarts. Standalone
servers without this setting retain the OS temporary-directory fallback. Ready jobs expire after 24 hours;
cleanup never removes an archive leased to an active download. Cancellation prevents
new downloads immediately; an existing reader may finish and its retained archive
continues to count toward the scratch budget until released. Expired, failed or
cancelled jobs do not create authoritative workflow data. Shutdown drains exporters;
unavailable scratch or export cleanup failures cannot prevent unrelated storage cleanup.
A disposed manager rejects new preparation before initializing scratch or timers.
Failed starts remove only directories created by that attempt, never pre-existing
unclaimed scratch with a colliding request ID. If start rollback fails, the directory
remains tracked for cleanup/retry, with a failed journal when storage permits.
These read-only export routes remain usable while migration pauses writes.
Only typed `ProjectBundleError` failures created by bundle validation/limits are
shown verbatim. Raw storage exceptions are redacted regardless of their message
prefix. Conflicting plugin requirements for the same plugin ID fail validation;
equivalent requirements are deduplicated. The loader also checks every included
project's plugin requirements against the manifest, so omitting or changing a child
plugin declaration cannot bypass the dependency contract.

The collector feeds each captured file directly into a backpressured ZIP writer;
there is no raw staging tree. It waits for each input to be consumed before reading
the next artifact, releases consumed byte buffers, and retains source fingerprints
rather than complete payloads. Parsed graph definitions remain for closure/boundary
validation. Compression runs during collection; the packaging phase closes the ZIP
and performs the final source check. SHA-256 is computed as ZIP output is written,
without rereading the archive. Only a closed, validated archive is atomically renamed
and published. Keeping this ZIP (rather than regenerating on download) preserves
stable length, checksum, selected versions and browser Range resume.

Defaults: 256 project/version artifacts, 64 MiB per project or dataset file, 512 MiB
total captured payload, 2 GiB scratch budget, and 32 MiB free-space reserve.
Version-selected bundles keep one artifact per project and allow up to 512 target
bindings (latest and published aliases), so both modes support all 256 projects.
Export also enforces the loaders' 1 MiB manifest limit against serialized UTF-8
bytes before publishing an archive; large titles cannot produce an unloadable ZIP.
Operators may deliberately set `RIVET_PROJECT_BUNDLE_MAX_BYTES` (up to 8 GiB) and
`RIVET_PROJECT_BUNDLE_SCRATCH_MAX_BYTES` (up to 32 GiB), and
`RIVET_PROJECT_BUNDLE_FREE_SPACE_RESERVE_BYTES` (1 MiB to 1 GiB). Scratch accounting
counts retained archives plus actual compressed output, including ZIP headers,
manifest and README, rather than raw payload size or a worst-case archive estimate.
Free-space checks run before output consumes the available credit, every 4 MiB or
one second of output, and after final source verification immediately before
publication. The last check cannot use credit measured before a potentially slow
source re-read. They keep the configured reserve plus 64 KiB
for bounded queued writes and small journal replacements; real ENOSPC errors still
abort and drain the writer. Failed archive removal blocks new preparation until owned scratch is removed;
it must not erase retained archive accounting. Capacity exhaustion fails rather than
deleting unexpired bundles. The Node loader defaults to 512 MiB total and accepts
`maxTotalBytes` for intentionally larger trusted bundles.

### Deployment scratch capacity

Production and development Compose automatically mount the private, disk-backed
`rivet_project_bundles` named volume at `/data/project-bundles`. The initializer
owns it as UID/GID 10001 with mode 0700. It is separate from workflow, recording,
runtime-library, app-data and local-upgrade roots, so exports do not inflate source
inventories or migration backups. It survives container recreation; normal job
expiry and cleanup remain responsible for disposal. Do not remove this volume
while downloads are active. Mounted dotenv cannot override the deployment root.
The staging preflight requires API and initializer to share this writable named
volume, separate from authoritative state volumes. A predecessor without export
scratch may add it on first rollout; an existing export volume cannot be silently
redirected. The isolated migration image rehearsal's replacement initializer also
sets export ownership and 0700 permissions instead of bypassing the production fix.
Compose passes optional payload/scratch budgets and the free-space reserve with
their normal defaults. These are limits/headroom, not preallocated disk space.

The Helm control backend uses a dedicated node-disk `emptyDir` at the same path,
bounded by `writableVolumeLimits.projectBundles` (default `3Gi`: the `2Gi` export
budget plus reserve and journal headroom). Execution, Evaluation, web
and proxy containers do not mount it. Container restarts retain it within the Pod;
Pod replacement discards exports, which can be prepared again. Increasing export
budgets also requires enough volume and whole-Pod ephemeral-storage capacity.

The old fixed 512 MiB reserve rejected even tiny exports on an empty 512 MiB tmpfs.
The incremental writer no longer has that requirement, but large retained ZIPs
still belong on disk rather than competing with workflow memory in tmpfs.
Keep `/tmp` and `/var/tmp` unchanged for ordinary RAM-backed Compose scratch.
For standalone deployments, select a private writable disk directory using the
root setting rather than raising RAM-backed temporary capacity.

After updating both images and deployment configuration, inspect the actual mount:

```sh
docker exec ops-api-1 printenv RIVET_PROJECT_BUNDLE_SCRATCH_ROOT
docker exec ops-api-1 df -h /data/project-bundles /tmp
docker inspect ops-api-1 --format '{{range .Mounts}}{{println .Type .Destination}}{{end}}'
```

Expect `/data/project-bundles` to be a Docker volume on disk, not tmpfs. The
host disk must still have room for retained ZIPs, the current archive and the reserve.
Updating only the API image cannot add the mount or its environment setting.

## Portability limits

Only saved server content is exported; unsaved browser edits are excluded.
Published selection uses saved latest only for children without publications;
legacy exports without a policy still honor individual Subgraph version choices.
Server settings, credentials, recordings, runtime libraries, environment
values, external services and arbitrary referenced files are not packaged. Values
already embedded in projects/datasets are included and may be sensitive.

Builtin plugin declarations from the entire closure are installed into the local
processor registry through the existing Node path. External plugins must be
installed and registered by the caller; bundles never install or fetch code.
Code-node npm dependencies and filesystem paths must also be configured locally.
Dataset mutations remain in memory, not in the extracted archive.

The server feature and public Core/Node exports must ship together. An older npm
package without `loadProjectBundle` cannot run this workflow; publishing packages
is a separate release action, not part of downloading or implementing bundles.
Before promoting this feature as available to npm users, bump all four public
packages through the lockstep release process, publish from `main`, and run a
downloaded bundle against that installed registry release. A successful workspace
or built-entry-point check is not proof of a published npm release.
The local release smoke on 2026-10-05 also installed the built Core/Node artifacts
into an isolated npm project (`--install-links --ignore-scripts`) and executed the
cross-project fixture through both public entry formats, without PnP/source imports.
That validates local package installation, not registry publication.

## Completion and release gate

The implementation covers dependency closure/version binding, all three storage
adapters, background ZIP lifecycle and resumable authenticated download, the
dashboard action, and the public Node loader. Regression coverage includes actual
download/extraction/local execution, failed preparation and direct retry, cancellation,
restart, capacity failures, legacy references, version/dataset isolation and corrupt
manifests. The owned large-dataset probe measures packaging memory/disk cleanup.

The final rollout step is still a coordinated lockstep public npm release, followed
by running a relocated downloaded bundle against that registry-installed release.
Local package builds or an unchanged published version do not satisfy that step.
Do not describe the feature as available in npm until this release gate passes.

## Regression checks

The 2026-11-25 export-dialog and output-header fixes passed the 325-test web suite
and all 12 headless cases in the two selected specs below. Coverage includes
rebuilt saved content, Published/Saved latest switching, malformed-response
recovery, and ordinary copy/paging clicks beneath the sticky header. App, CLI
and web builds also passed. These are local regression results.

```powershell
yarn workspace @valerypopoff/rivet2-node exec tsx --test test/projectBundle.test.ts
yarn workspace @valerypopoff/rivet-app test:files src/io/DesktopProjectBundle.test.ts src/io/TauriIOProvider.test.ts src/hooks/useLoadProject.test.tsx
yarn workspace @valerypopoff/rivet-app-executor exec tsx --test bin/executor.projectBundle.test.mts bin/executor.outputSelection.test.mts
cargo test --manifest-path packages/app/src-tauri/Cargo.toml --offline project_bundle --no-default-features
yarn workspace @valerypopoff/rivet-studio-server-api exec tsx --test src/tests/project-bundle.test.ts src/tests/project-bundle-sqlite.test.ts src/tests/sqlite-workflow-backend.test.ts src/tests/managed-execution-service.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/kubernetes-contract.test.ts src/tests/proxy-image-contract.test.ts
node --test deploy/studio-server/scripts/staging-docker.test.mjs deploy/studio-server/scripts/local-upgrade-rehearsal-safety.test.mjs
node --test scripts/ci/api-test-shards.test.mjs
$env:PLAYWRIGHT_HEADLESS='1'
$env:PLAYWRIGHT_SLOW_MO='0'
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:5174'
yarn studio-server:ui:observe '[\\/]project-bundle\.spec\.ts$' '[\\/]fullscreen-output-search-paging\.spec\.ts$'
# The desktop fixture imports source modules and requires a Vite development server.
yarn studio-server:ui:observe '[\\/]desktop-project-bundle\.spec\.ts$'
```

The browser fixture uses owned API responses and a real exporter, browser download,
ZIP extraction into another directory, and Node execution, plus delayed/lost start
acknowledgements, failed preparation followed by retry without reloading the
workspace, and the shared modal theme. Port changes in the referenced graph must
still permit export. A genuinely missing target graph must identify the caller
project/graph/node and target project/version, remain readable on a narrow
viewport, and allow retry after repair. API tests cover auth, range resumption,
redaction, cancellation, restart, coherent closure and reader retention,
including cancelled reader capacity, held terminal journal writes, retry after
failed expiry removal and unclaimed scratch preservation.
Held-journal fixtures cover both success/failure acknowledgements and prevent
downloads from escaping a failed publication; they use explicit gates,
not sleep-based race timing.
The desktop-editor Playwright fixture exercises the real editor and desktop IO
adapter with owned native read replies: manifest/member save paths, unsaved entry
execution, preflight error toasts, cancellation during bundle and environment
preparation, recovery, and entry dataset capture while the selected provider changes.
The editor regression and Node sidecar integration both use a nested entry path,
so folder discovery cannot mask a lost manifest binding. Tab tests cover remembered
membership during baseline recovery, reopening existing members without replacing
live data, and stale reads/imports after a manifest rebind.
The standalone executor WebSocket fixture checks cancellation, unsaved entry/member
execution and the captured entry dataset protocol against a real Node process.
It can also execute the built native sidecar rather than the development Node
runtime. On Windows, after building the executor, run:

```powershell
yarn workspace @valerypopoff/rivet-app-executor run build
$env:RIVET_TEST_PACKAGED_EXECUTOR=(Resolve-Path packages/app-executor/dist/app-executor-x86_64-pc-windows-msvc.exe).Path
yarn workspace @valerypopoff/rivet-app-executor exec tsx --test bin/executor.projectBundle.test.mts
Remove-Item Env:RIVET_TEST_PACKAGED_EXECUTOR
```

The native smoke covers cross-project execution, member entry points, unsaved
entry edits and captured datasets. The deterministic preparation-cancellation
gate remains in the source-process variant; native smoke does not inject code
into the executable. Desktop release workflows run the native smoke on each
platform before release promotion. Build Core first when using a downloaded
frontend artifact, since that artifact does not include Core's test imports.
An installed older desktop release does not gain this feature from server updates;
the app and its bundled executor must both be rebuilt or updated.

The real ZIP execution fixture includes a valid mutual-project call through a
different graph; an indirect cross-project cycle through a local helper is rejected.
Node tests cover two versions of one target, repeated processor isolation,
public ESM/CommonJS entry points, legacy alias datasets (including empty snapshots),
corrupt/incomplete mappings, size bounds and escaping paths. Artifact reads are
bounded by the captured file size plus one overflow byte, including when a file
grows after its size check; whole-file reads cannot bypass the memory limit.
Cancellation tests abort during an artifact read and check that its handle closes
without opening the remaining artifacts. Native tests cover BOM compatibility and
invalid UTF-8 rather than relying on mocked browser-native replies for decoding.
Node's `pretest` builds both package entry formats so this check does not depend
on stale local artifacts.
The `test` command invokes that preparation explicitly because Yarn does not
automatically run arbitrary `pretest` lifecycle scripts.
The closure fixture covers prefab/non-main targets, legacy back-edges, attachments
and a second version of the root. Storage failure followed by retry is covered.
No Kubernetes rehearsal or production migration is required.

The shared `project-bundle-download-contract.ts` fixture exercises actual HTTP
upload/save/publish/export/download routes, full and Range ZIP responses, unauthenticated
download rejection, extraction into another directory and local Node execution.
It exercises legacy mixed-version exports and both bundle-wide policies (one
artifact per project), a dependency in a non-main graph and a stale-hint legacy
reference. Root/child/version datasets share an ID
but contain distinct rows, proving isolation rather than merely checking metadata.
Every fixture HTTP request, including download bodies and disposal, has a deadline
so an unresponsive endpoint cannot strand the test runner.
Filesystem and selected native-SQLite variants run in the normal API test list.
The shard-manifest check ensures these files remain assigned to CI. Deployment
contracts render Helm and inspect Compose mounts, ownership, environment settings
and capacity validation; they do not launch a Kubernetes cluster.
`proxy-image-contract.test.ts` also checks that the Compose initializer mounts
every writable API storage directory and its ownership loop covers exactly those
mounts, independent of directory order. The export root must receive private 0700
permissions. New storage mounts must extend this coverage, not preserve an old
literal shell-loop snapshot. Include this test when changing export deployment.
The SQLite fixture installs an isolated serving selection; supervisor startup and
migration validation remain covered by the local-upgrade tests.

For managed end-to-end verification, reuse the existing opt-in owned-services gate:

```powershell
yarn workspace @valerypopoff/rivet-studio-server-api run test:async-managed
```

This command creates and deletes isolated PostgreSQL and S3-compatible containers;
it accepts no deployment URL and never touches production data. The shared bundle
contract runs through the real managed API, PostgreSQL revision catalog and S3 SDK,
with a non-empty bucket prefix and no local project files. It also checks disposed
export cleanup. On 2026-10-06 this passed with PostgreSQL 16.8 and a local MinIO
fixture, in addition to the normal filesystem/SQLite checks. This is protocol and
backend evidence, not a claim that every operator's live cloud credentials, SSL
certificates, quotas or disk mounts have been verified.

For an opt-in capacity measurement, not a slow CI regression:

```powershell
yarn workspace @valerypopoff/rivet-studio-server-api exec node --expose-gc --max-old-space-size=256 --import tsx src/tests/helpers/project-bundle-capacity.ts
```

The probe owns six random 16 MiB datasets, measures the real exporter and deletes
all its fixtures. On the Windows checkout on 2026-10-06, the same 100,669,652-byte
payload used 176,500,776 peak scratch bytes with staging, versus 75,824,760 with
incremental writing (57% less). The latter produced a 75,824,601-byte ZIP in 2.89
seconds versus 3.14 seconds before. Sampled peak heap was 140,601,248 bytes;
RSS increased from 347,684,864 to 443,109,376 bytes, comparable to the old writer's
101,527,552-byte RSS increase. Export scratch after disposal was zero. These are fixture/host
measurements, not universal memory or latency guarantees; the loader intentionally
materializes project/dataset snapshots when executing them.

Native desktop bundle tests create each temporary fixture directory exclusively,
using a process-local atomic sequence. Wall-clock nanoseconds do not guarantee
distinct names: the December 2 Intel macOS run exposed parallel tests sharing
and removing one another's fixtures. Keep their existing parallel execution,
bundle-validation assertions and cleanup checks; do not mask the race by
serializing tests or changing application bundle loading.
