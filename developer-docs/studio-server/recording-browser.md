# Run recordings and playback

Use **Run recordings** to inspect a saved run and its captured project.
Use [Run statistics](recording-search-performance.md#run-statistics-by-endpoint-and-project)
to aggregate retained runs across projects or endpoints.
[Recording durability](recording-durability.md) owns capture, persistence,
retention and recovery. [Publication](workflow-publication.md#recording-index-and-api-shape)
lists the API routes.

## Browsing and opening runs

The footer opens **Any**, even before the catalog loads. **Inspect recordings**
starts a fresh session for the selected project's immutable ID, including
projects with no history. Show the project details card only for a specific
project. Keep the Project picker searchable while loading, preserving typed
text and focus when options arrive.

`useRunRecordingsController.ts` owns session, selection, catalog and deletion.
`useRecordingRunsQuery.ts` handles root pages and searches.
`useRecordingSubRuns.ts` loads child families. See
[query ordering](recording-search-performance.md#immediate-modal-interaction)
for concurrent loading and stale responses.

| Action | Result |
| --- | --- |
| Open a replay or dismiss via the backdrop | Keep the session, filters, results, page, expanded families and their sort choices. |
| Close explicitly | Discard the session. The next ordinary opening starts at Any. |
| Refresh | Keep the project and focus. Reload the catalog and first page with All outcomes, 20 families per page, no input filter and collapsed families. Discard stale reads and preserve input-path history. |
| Close the input filter | Cancel the search, clear the applied filter, keep draft values and restore focus to the opener. |

Refresh stays available during reads and after errors. Disable it while
opening or deleting a recording. It must never repeat a write or reload the
editor.

`RecordingWorkflowSelect.tsx` and `RecordingRunsTable.tsx` render the controls
and results. Keep the Project row below the title and the pagination footer
visible. At 720px or narrower, stack filters and results with a scrollable
content area and a bounded list viewport. Check keyboard access and wheel
scrolling at 390px.

The catalog includes published projects and projects with retained runs.
Use the recorded endpoint name and identity for each row, even after a rename
or reassignment. **Bad only** includes failed and suspicious rows. A caller can
handle a Subgraph error and still succeed. Derive child failure from execution
outcome, including an Error with an empty message.

The recordings modal requests `includeSubgraphRuns=true` for an individual
workflow. Its scope includes direct recordings plus `subgraph_project` recordings
sharing a nonempty correlation ID with a retained, non-Subgraph recording owned by
that workflow. This includes nested called projects, but does not treat an inbound
child recording as an anchor that pulls in the caller's other children. Each row
keeps the project name and endpoint/called graph visible. Its replay-owning project
path (without `.rivet-project`) is hidden until **Show diagnostic details** is
chosen from the card menu; there is no inline disclosure control. Subgraph rows
also show **Execution correlation ID** in the revealed region, with a **Copy**
button that copies the exact `executionIdentity.correlationId`. This is the shared
execution-family identifier, not the recording ID or immediate parent ID. Neither
the menu action nor Copy opens playback or changes subrun grouping. Clipboard
success/failure is announced inside the details; the ID remains selectable if
copying is denied. The clipboard helper is shared with Published endpoints and
apps, including the fallback for HTTP deployments. The temporary fallback field
stays within the active modal's focus boundary and is removed before restoring
the Copy button's focus. Any remains the deduplicated all-recordings scope.

## Collapsible recording families

`recording-run-hierarchy.ts` groups rows by the exact execution correlation ID.
A single non-Subgraph row is the primary. Never infer a family or immediate
parent from names, paths or timestamps. A missing or ambiguous primary yields
a **Related sub-runs** context row. Unlinked legacy rows remain independent.

Ordinary browsing requests `groupByRoot=true`. Apply pagination after choosing
one metadata anchor per family. Twenty slots represent twenty top-level
entries. Load children on disclosure in pages of at most 100. A child-only
status match gets a context row. Honor the response's `familyContext` flag
even when a partial page shows one apparent primary. Using that primary
would hide other descendants.

**Filter by input**
searches only primary/root recordings (non-`subgraph_project` rows, including legacy
rows without surface metadata). It never promotes a child-only match into a root.
Expanding a root fetches all linked child metadata through the authenticated
`GET /api/workflows/recordings/:recordingId/sub-runs` path, in pages of at most 100.
These children bypass both input and status predicates and do not inflate match
counts or search progress. List responses include a browse-only `hasSubRuns`
presence flag computed from retained metadata across projects, independent of
status/input filters.
Roots with no discoverable children have no disclosure button; loaded empty
families also lose the button. Unknown presence from older API replicas retains
lazy discovery for compatibility. Already loaded children remain accessible even
if a stale presence snapshot says false. The flag is not persisted, requires no
schema migration, and does not fetch replay artifacts or issue per-root HTTP calls.
Live recording pages use PostgreSQL. Keep full-history child-presence aggregation
out of point lookups and retention.
PostgreSQL materializes the bounded metadata page before projecting presence.
Its aggregation includes only keys from that page, but counts all retained
primaries/children for those keys across projects and statuses. This preserves
global ambiguity detection and avoids grouping unrelated recording history or
repeating a full-history scan for each visible root. The selected page and
presence share one SQL statement snapshot; keyset timestamps retain PostgreSQL
microseconds and outer ordering remains newest-first. No index/schema migration
or additional database/HTTP round trip is required. Without a correlation index,
PostgreSQL may still scan metadata to find matching keys; this is not a claim of
constant-time listing or a rewrite of the existing family-pagination query.
Loading/failed disclosure controls provide feedback and retry; complete families
are published only after all pages load. View replacement
aborts pending child reads and discards late replies. An absent or ambiguous primary
key cannot manufacture ancestry. Changing workflow/page/filter resets expansion;
appending root matches preserves expanded correlation keys. Context disclosures
use `context=all` in Any or for a caller's foreign-project anchor, and
`context=project` for an anchor owned by the selected project. The latter only
includes other projects' children if the anchor's project also owns a caller
under that key, matching the normal project browse scope. The ordinary root-owned endpoint still requires a unique retained
primary. Counts and page bounds come from the family query, not catalog row totals.
Catalog/status summary counters continue to describe retained recordings, including
children; deleting a child must not optimistically subtract a family page slot.

`recording-workflow-scope.ts` owns the metadata-only PostgreSQL selection for
recording families. Window ranking uses global primary-key cardinality before scope
and status eligibility, preserving ambiguity across pages/projects. This scans
metadata to compute exact family anchors; it does not read replay artifacts, add
a materialized index, or change recording compression/retention. Existing API
clients without `groupByRoot` retain individual-recording pagination. No schema
migration is needed. Input search remains root-only with its existing cursor contract.

### Ordering and virtualization

Select top-level rows newest first with a recording ID tie-breaker. In an
expanded family, sort loaded children oldest first by `createdAt` and then
ascending ID. **Project name (A–Z)** compares the captured name ignoring case,
then uses the same chronological tie-breakers. Fall back to the recorded
filename and then the workflow ID when the name is absent. Display a missing
path as **Unknown**.

Place the sorting row above the first child, outside the vertical connector.
Sort each family independently, including Related sub-runs. Sorting uses
loaded metadata without fetching or opening a replay. Keep the selection
across collapse and virtualization. Reset it with a new result set.

Measure the sorting header and each child separately. `recordingRowGap` drives
virtual offsets and connector cutoff. A changed successor invalidates the
preceding offset, including offscreen. Retain measured card heights when valid.
Opening diagnostics changes the height of the affected card.

New captures use logical run start for `createdAt`. Editor uploads pass an
optional ISO timestamp in `x-rivet-recording-created-at`. Old clients and rows
can use persistence time. Preserve imported timestamps. The field affects
ordering, keyset pagination, statistics and retention, so long-running work
can already be old when saved. Never derive an authorization decision or infer
an old start by subtracting duration from upload time.

## Recording duration display

Run and Subgraph cards show duration in the header's top-right corner. Successful
runs omit the default **Succeeded** pill; other status badges sit at the top left,
immediately before the timestamp in the same header line, rather than occupying
a separate row. On narrow cards, long timestamps
wrap beside the badge while duration stays at the top right. The shared browser
layout check covers this placement for primary runs and Subgraph cards.

The stored `suspicious` outcome is displayed as **No final result** in both the
recordings list and playback, with the explanation **The run ended without a
confirmed final result.** This covers an excluded final `output` and unsuccessful
early termination; it does not classify ordinary empty or `null` values, or an
absent `output` key, as failures. Missing terminal evidence without a saved outcome
continues to display **Outcome unavailable**. Stored statuses, filters, statistics
and recording compatibility are unchanged.
The playback-history browser fixtures use the shared sign-in helper before
waiting for the dashboard, so they run against both protected local stacks and CI.

A visible three-dot **Recording actions** button sits at the bottom right.
Its menu offers **Show diagnostic details** (or **Hide diagnostic details**)
followed by a separated red **Delete** action at the bottom.
The trigger is absolutely positioned and adds no row or vertical padding to the
card. Only the final content block reserves horizontal clearance; family controls
and revealed diagnostic fields stay clear of its hit area. Browser checks compare
card height with and without the trigger and check long wrapped content on narrow
cards, including expanded diagnostic fields.
It uses the existing Floating UI library for positioning and keyboard navigation;
the popup stays inside the dialog's focus boundary and outside the virtual list's
clipping. Escape and outside clicks dismiss the menu; position updates follow
scrolling, and disposing the row removes its popup. Virtual-list focus can adjust
scroll while opening a menu, so scroll itself must not dismiss this popup. Deletion
and playback locks disable its trigger and close any open menu. The actions keep
their existing request and deletion safeguards.

`RecordingRunsTable.tsx` formats recording durations to two decimal places in
milliseconds or seconds (including the seconds component of minute durations).
Rounded integer centiseconds carry values at minute boundaries correctly, without
converting a formatted string back to a number. Invalid, missing, negative or
non-finite timings display `Unavailable` rather than crashing the modal or
presenting a misleading zero.
This is presentation-only: stored `durationMs`, replay timings and statistics
retain their original precision. App's `recordingPresentation.test.ts` covers
fractional milliseconds, seconds, minute-boundary rounding and missing/invalid
values. The recordings-modal cases verify the saved duration, missing success
pills, desktop/narrow header placement, child-card layout and accessible menu
actions. Status filtering and stored status values are unchanged.

## Called projects and deletion

The PostgreSQL recording repository uses metadata for ordinary counts,
status filters and offset pages. Bounded
input search uses the common root-only predicate and root-only `scopeCounts`, for
both Any and an individual workflow. Child discovery queries only metadata tied
to a retained primary ID, never child input artifacts. Deleting a discovered child
removes it without changing root matches/progress; deleting a matched root retires
its discovered children and rescans roots after a successful catalog refresh.
Search deduplication is owned by
the individual search effect's local Set, not a second mutable ref shared across
replacement searches.
Keyset continuations are bound to the include-child flag and reject non-boolean
flag payloads, preventing a malformed or direct-only
continuation from silently selecting an expanded scope. The fingerprint includes
the root-only search policy so pre-change child-inclusive cursors fail explicitly.
The backend option defaults to false to preserve migration verification and
existing direct-project consumers. Statistics and retention ownership are unchanged.
After a confirmed delete, the current view removes that row immediately. A later
catalog/scope refresh failure reports that deletion succeeded but refresh failed;
it must not restore the deleted row or imply the mutation can safely be repeated.
The same acknowledgement subtracts that row from known page/scope counts, its
owning project's catalog counts and Any totals, including its failed/suspicious
status. Counts never go below zero; successful refresh replaces these local
adjustments with server counts. Failed DELETE requests do not adjust counts.
Cached counts for a different workflow are invalidated rather than guessed.
Deleting a non-Subgraph root with a shared correlation key can also remove its
retained children from the caller browse scope. Both ordinary pages and filtered
matches retire that obsolete scope immediately, even if the following catalog
refresh fails. An active input search restarts through the existing guarded search
effect after the catalog refresh succeeds.
Deleting a discovered child does not rescan roots. A filtered root deletion
restarts the guarded root scanner, including in Any; ordinary Any deletion reloads
only its current page. Roots without a correlation key cannot anchor related
children. Workflow-selector counts explicitly say `in this project`: they describe
recording ownership, whereas selecting a workflow expands the table to related
children. Any's count remains the unique all-recordings total.

Historical recordings without correlation metadata cannot be linked reliably.
If their root recording has been deleted, child replays remain available under
Any or their own project, but are no longer discoverable through that root's
project scope. Listing never infers relationships from names, timestamps or paths.

## Recording input-path history

Run recordings remembers trimmed input JSON paths when Apply accepts the filter.
The history is browser-local (`rivet.run-recordings.input-path-history.v1` in
localStorage), shared across workflow scopes and browser tabs on the same origin,
and retained across modal close and page reload. Only paths are remembered, not
filter values or recording payloads; history is not stored in server settings.
Exact, case-sensitive paths are deduplicated and ordered most recently
used first. Focusing or clicking the path field opens the saved-path dropdown;
Arrow Down enters it, Tab navigates its selection/delete buttons, and Escape
returns to the field without closing the recording modal. Selecting a path edits
only the draft; deleting one affects only history, not the draft or active search.
Paths rejected by Apply's client-side validation are not remembered. Unavailable
browser storage falls back to in-memory history without preventing searches or
showing recovery warnings.
Uncommitted history changes remain authoritative in memory after a failed write,
so refocusing cannot forget a new path or resurrect a deleted one from stale
storage. The helper retains this fallback for the browser document, including
modal close/reopen. Pending per-path add/delete actions are retried against the
latest readable list, rather than overwriting it with an old whole-list snapshot.
This preserves unrelated additions and deletions made in another browser tab.
Shared history is still a best-effort browser preference, not transactional
multi-writer project storage. The dropdown itself can take focus so clicking its
padding or scrolling a long list does not dismiss it.
It cannot preserve failed writes across a page reload while storage is unavailable.
Cleared storage is treated as an empty history, not as an inaccessible backend.

## Opening a replay

When a run is opened, the hosted editor:

- fetches the serialized recorder payload
- deserializes that payload with the runtime `ExecutionRecorder` export before setting Rivet's loaded-recording state
- opens a virtual replay project path such as `recording://<recordingId>/replay.rivet-project`
- loads the replay project and optional dataset through `HostedIOProvider`
- switches the live selected executor to browser replay mode
- serializes recording/project open commands in the editor iframe so overlapping async loads cannot mix a replay project from one run with a recorder payload from another
- restores the recorder that belongs to the active virtual replay path when the user switches between open recording tabs
- refetches and restores the serialized recorder from the virtual replay path after an iframe/page reload, so a replay tab does not fall back to running the graph with default inputs
- clears any staged recorder cache if the replay project fails to open, so a later retry cannot inherit a stale recorder
- treats the replay snapshot as read-only

### Loaded-recording presentation

The editor locks workflow edits as soon as it recognizes a `recording://` tab,
including while playback data loads. On an ordinary project the lock applies
only while that tab owns a loaded recording. If a recording loads over the
node library or web app editor, show the graph and restore the previous
workspace selection on unload. Other projects remain editable.

Users can search, copy nodes, inspect settings and outputs, replay the run
and drag nodes for a clearer view. Node settings stay read-only without a
banner. Warn on attempted edits, including wire connections. Block Cut
before it changes the clipboard and Delete before it opens a confirmation
or clears selection. Node moves leave Undo and Redo untouched.

The editor action bar becomes a compact recording panel while the active tab owns
a loaded recording. Its controls retain Play/Abort, Pause/Resume and the existing
More menu. Standalone `recording://` tabs opened from Run recordings do not expose
Unload: they have no ordinary project mode to return to. Close their project tab
when finished. `canUnloadCurrentProjectRecordingState` is shared by the action bar
and unload handler, so a stale or programmatic unload cannot detach their replay.
Ordinary desktop/hosted projects with an overlaid recording still offer Unload,
including pathless projects; it returns them to live mode. Unload uses a neutral
background and hover state, not a warning color; Play retains its green action
style. Primary controls align left; More stays
at the right of the same row. The panel fits its contents, with a viewport-aware
readable width cap for long text, and uses the evaluation panel's base typography,
padding and outline. The details area has 64px of font-scaled right padding,
roughly half the Play Recording button width. This padding applies only to the
content; buttons keep their existing alignment and the panel retains its width
cap. After a 12px gap below the controls, two simple rows show:
the colored outcome tag followed by saved date/time; and Endpoint at execution.
The headless playback regression checks both panel and details-area overflow at
14px, default 15px and maximum 20px UI sizes in a narrower window, using the real
font-token generator and including long unbroken failure text. Padding remains
font-scaled without adding resize observers or
measuring button widths in application code.
Duration and LATEST / LOCAL EDITOR / PUBLISHED tags remain in the recording browser,
not this compact editor summary. Only an actual recorded endpoint is shown;
missing endpoints and synthetic Subgraph graph labels display an em dash instead
of falling back to a graph name. Error/warning detail remains below these rows.
Project/graph names, scheduled names, related-run keys and the inferred-metadata
notice are intentionally omitted from this compact panel. The text
is selectable; long details scroll inside the panel instead of covering the
canvas. Other project tabs retain their ordinary live controls.

An open recording tab shows the same `video-line.svg` recording icon as the server
library UI, before its title. Its green/red/yellow color follows the original
recorded outcome (including an unknown outcome's yellow warning), not playback
completion or abort. Small, non-persistent tab indicators retain this decoration
across tab switches and opening another recording; they retain no event payloads.
Indicators are path-bound, follow path rebinding and clear on unload, replacement
or close, including inactive-tab cleanup. Ordinary tabs have no recording icon.
Recording tabs do not show the unsaved-changes dot. This includes detached
`recording://` snapshots before activation. Marker suppression
does not reset actual dirty flags, and ordinary editable projects
without a loaded recording retain their marker. Closing a detached `recording://`
snapshot skips the unsaved-changes dialog because its layout edits are disposable;
this covers active and inactive tabs. Editable source-project
files still require confirmation for unsaved changes, even with a recording loaded.
The shared `isRecordingSnapshotPath` predicate owns this distinction; a recording
icon or global playback selection is not sufficient reason to discard source edits.
Saving a detached recording in place returns `false` with a read-only warning toast,
before any persistence is attempted. It does not recommend Save As, which the
hosted editor's menu policy does not expose. Repeated Save presses reuse one
warning toast. Where available, explicit Save As retains its normal new-file flow, while
genuine save failures still produce error toasts. The provider's read-only guard
remains as defense in depth; the warning does not mark the snapshot clean or emit
a successful-save acknowledgement.
When a successful Save As changes the tab binding, the loaded recording and its
tab indicator follow the new path so playback controls stay reachable. This is scoped
to that exact project, including pathless desktop projects; another active
recording must not move with it. Failed/canceled saves and newer path changes
never rebind playback from stale save results.
An ordinary in-place save does not reselect the recording or reset a pending
playback reservation; only an actual, accepted path change moves ownership.

Test save warnings, persistence failures and Save As ownership through
the public workspace-save hook, including pathless desktop tabs. The hosted
menu hides Save As. Cover clipboard contents, history and attempts to apply
a previously prepared Graph Builder draft in the editor tests.

The headless `recording-playback-history` test covers selection after Delete,
read-only settings, Run Activity and repeated playback. After moving nodes,
close both active and inactive replay tabs without a save prompt.
`project-tab-shortcuts` verifies that editable tabs still prompt on close.
The recording browser tests cover the transition from a detached replay
without an Unload action to an ordinary project with an unloadable recording.

The canvas border follows the **original recording**: succeeded is green, failed
is red, suspicious/control-flow-excluded is yellow. Replaying or aborting playback
does not overwrite that recorded outcome. Shared timestamp/status formatters keep
the modal and editor consistent.

`GET /api/workflows/recordings/:recordingId/summary` returns the same run summary
using a PostgreSQL metadata lookup by ID. It
uses the existing control-plane authentication and no-store policy, does not read
recording/project blob bodies and returns 404 for a missing recording. There is
no new schema or recording-file format. The bridge retains this display-only
snapshot with the recording, including tab switches and virtual replay reopening.
The optional request is bounded to five seconds and validates the recording ID
and outcome before display. If an older server cannot provide it, playback still
works with event-derived timing and outcome, without an extra fallback notice.

Desktop/imported and evaluation recordings without server summaries infer root
outcome and timing from their existing events. Handled child
errors do not make an otherwise successful root red; late root failures do. A
recording without terminal evidence stays yellow and says its outcome is
unavailable rather than claiming success. Missing endpoint metadata is
not invented.

Fallback outcome inference uses the recorded entry's exact root/graph-run identity
when present, not graph ID alone: a recursive invocation can reuse the entry graph
ID without becoming its completion or failure. Child-only artifacts use their first
graph entry even when that entry retains a parent-run ID. Legacy artifacts without
execution identity retain graph-ID fallback. The compact presentation no longer
derives unused project/graph names or duration, nor subscribes to project edits;
it does not copy/reverse the entire event history to find the final root outcome.

Subgraph target display in a recording is snapshot-only, in both the node body
and the node settings. It does not load the live catalog, preview a target or
probe Published availability. A detached replay has a fresh project ID, which
must never be passed as a live bundle caller or treated as bundle membership.
The `recording://` path selects this presentation before recorder activation and
keeps it until the tab closes; a local/desktop project uses it only while that exact tab
owns a loaded recording. Switching to an ordinary tab restores its normal picker.
Available cached/open-tab names are display hints only; targets without available
names retain their IDs. No historical name is invented, no boundary is refreshed,
and playback still uses the saved events and authored boundary. Bundle isolation
and all live preview/execution authorization remain unchanged. Regression coverage
uses a detached root replay with cross-project nodes and a preview endpoint that
would return 403, asserting no live target reads before/during repeated playback,
in settings, or after unloading the detached replay.

## Verification

Follow [the Playwright setup](development.md#observable-playwright-flow).
Run `yarn workspace @valerypopoff/rivet-studio-server-web test` and
`yarn studio-server:ui:observe run-recordings-modal.spec.ts recording-playback-history.spec.ts`.
Check keyboard disclosure, multi-page families, sorting, copying IDs, long
paths, stale results, deleted roots, failed refresh and replay after reload.
Compare the recording's original outcome with the playback UI. Check actual
Run Activity rows on the selected occurrence.

With Docker available, exercise scope selection and statistics against
disposable PostgreSQL storage.

```sh
yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/recording-workflow-scope.test.ts src/tests/managed-recordings.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api test:statistics-managed
```
