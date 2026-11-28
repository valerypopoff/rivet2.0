# Run recordings UI cleanup plan

Status: complete. The latest sorting retention, inline status and outcome-label follow-up was completed on 2026-11-28. Earlier sections retain their original validation history. This plan covers the recordings UI, not storage migration or recording capture.

## Completed scope

- [x] Hide `Related run key` on primary recordings, including correlated roots with sub-runs.
- [x] Keep the key on called-project Subgraph recordings for debugging (now
      available through the Recording actions menu; see the follow-up below).
- [x] Remove the selected-workflow `Recording scope` label and explanation.
- [x] Preserve correlation metadata, family grouping, expansion, replay and deletion behavior.
- [x] Select root cards by stable recording ID in browser tests instead of removed display text.
- [x] Document the presentation contract in [workflow-publication.md](workflow-publication.md).

## Verification completed

- Prettier and `git diff --check` pass.
- Four headless Playwright regressions pass: root expansion and card presentation; linked child filtering/deletion; filtered root deletion; root deletion with failed catalog refresh.
- Browser assertions verify that root keys and scope text are absent while child keys remain visible.

## Project navigation follow-up (2026-11-03)

- [x] Label the picker **Project** and use project terminology in the subtitle and Any option description.
- [x] Associate the Project label with the existing picker input for accessible naming and click-to-focus.
- [x] Add **Inspect recordings** immediately after Rename in every project context menu, reusing the footer recording icon.
- [x] Open a fresh session scoped to the clicked project's stable ID, clearing retained filters and pagination.
- [x] Keep projects with no recording catalog entry selected with an empty history.
- [x] Preserve temporary dismissal/footer reopening and restore Any after explicit close.
- [x] Document the selection and reset contract in [recording-search-performance.md](recording-search-performance.md).

Six focused headless Playwright regressions passed: mouse project inspection; keyboard inspection of a project without recordings; refresh during catalog loading; explicit-close reset; an empty catalog; and deleting the final recording. The inspection cases hold the catalog response to verify selection through asynchronous loading, and assert menu order/icon, cleared status filters, accessible naming and label focus. Documentation links and `git diff --check` also pass.

No implementation tasks remain for these UI changes. They do not change API responses, persisted recording identities or backend filtering.

## Immediate opening follow-up (2026-11-12)

The revised scope removes blocking UI dependencies while retaining existing API
and storage behavior. SQL tuning and a separate lightweight catalog are conditional
follow-ups requiring measurements, not prerequisites for entering or applying a
filter.

- [x] Render Project/Any and filter controls before catalog or initial-page reads finish.
- [x] Keep the Project picker searchable while loading and preserve its query and focus when options arrive.
- [x] Initialize the session and inspected project before requests; never briefly query Any for a project-specific entry.
- [x] Allow Apply to supersede initial browsing, retaining active-search, deletion and replay protections.
- [x] Keep catalog errors/retries independent from results and protect deletion refreshes from stale opening snapshots.
- [x] Distinguish unknown totals from zero; preserve root-only search progress, family pagination and retained orphan-history totals.
- [x] Preserve temporary dismissal, explicit close, Refresh, project selection, input edits and focus.
- [x] Add a reproducible delayed-startup timing fixture and deterministic held-response browser regressions.
- [x] Measure fresh and retained opening separately and prove reopening adds no requests.
- [x] Verify compiled-worker cold startup separately instead of treating mocked browser timings as warm-worker evidence.
- [x] Complete local validation and record the final results below.

The implementation and measurement boundaries are documented in
[recording search performance](recording-search-performance.md#immediate-modal-interaction-november-12-2026).

Validation: the full 88-case browser suite passed, including the late-arriving
picker regression and delayed-startup timing check, along with 20 unit tests. The production web build, targeted
lint, formatting, test-style and documentation-link checks passed. Differential
typechecking found no added diagnostics (the broad existing web check has 53).
In the five-second delayed-response fixture, median time to filtered results
fell from the 10.66-second baseline to 1.95 seconds. No production speed claim,
database change or cloud activation is included.

### Reconciliation with the approved seven-step plan

| Plan item                                           | Implementation and evidence                                                                                                                                                                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Separate opening, project-choice and result timings | The browser fixture measures fresh controls, catalog arrival and first filtered results, then retained controls/results. Three follow-up runs preserve the session without another request. Compiled-worker cold/warm timings are measured separately. |
| Controls independent of metadata                    | Project/Any and filters render before responses; counts and progress remain unknown until reported.                                                                                                                                                    |
| Initialize before issuing requests                  | The session generation and initial project gate the first requests. Project-inspection regressions reject an accidental Any request.                                                                                                                   |
| Preserve request/lifecycle ownership                | Catalog, retry, deletion, Refresh and retained-session tests cover late responses and committed deletions. Explicit close ends the session.                                                                                                            |
| Apply supersedes initial browsing                   | Held-response tests prove a filtered result arrives before catalog/browse completion and their late responses cannot replace it.                                                                                                                       |
| Optimize the server only with evidence              | No API/query/schema change is needed to unblock controls. A lighter catalog remains conditional on measured project-choice latency after deployment; synthetic delays cannot justify that rewrite.                                                     |
| Local concurrency and compatibility validation      | Browser coverage preserves orphan history, empty projects, root-only counts, family pagination, Stop, replay and deletion; compiled-worker tests cover immediate preparation and failure recovery.                                                     |

All local implementation steps are complete. The fresh-control half-second goal
and actual production project-choice latency are not claimed as achieved: the
next authorized deployment must measure them. No database or catalog rewrite is
implicitly required by this checklist.

The completion audit reran the updated timing case three times and five related
browser journeys. All passed, as did the API build and nine compiled-worker
regressions. Release preparation also passed all 88 browser cases against the
production build with the CI configuration, all 275 web package tests and the
root style checks. The normal editor CI shards now include this modal suite;
fixture startup rejects unexpected API traffic instead of using an ambient
server.

## Project selection on refresh (2026-11-20)

- [x] Use **Inspect recordings** to seed the project when starting a session.
- [x] Reload the current project's runs and catalog on **Refresh**, keeping the
      selected project visible while the catalog response is pending.
- [x] Preserve the refresh defaults for filters and page size, and restore Any
      on explicit close.

The context-menu regression reproduced the selection reset on the old frontend.
It checks the selected project during and after catalog loading and verifies
the refreshed runs request uses that project ID. All seven focused browser
tests passed against a fresh local build. See
[the refresh lifecycle](recording-search-performance.md#refresh-and-session-lifecycle).

## List viewport follow-up (2026-11-22)

- [x] Remove the recordings list's outer visual frame and keep a horizontal
      separator above the fixed footer.
- [x] Keep 12 px above and below the list and 8 px between cards and the scrollbar.
- [x] Preserve independent sidebar spacing, measured row heights, pagination and
      the stacked layout on narrow windows.

The local web build and seven focused headless Playwright journeys passed. They
cover scroll-limit spacing, desktop/narrow layout, pagination, filtering, filter
cancellation, empty histories and virtualized sub-run ordering in both ordinary
and bad-only input searches. Documentation links, formatting and the Studio
Server test-style checks passed. This is a presentation change; recording storage
and production recompression are unchanged.

## Project context-menu follow-up (2026-11-22)

The 2026-11-26 project-summary redesign supersedes the width, outline and status-row
presentation below: menus now use a viewport-capped 274px width, a Settings strip
with a separate reference-details link, and outlined contribution-only summaries.
The [current publication rules](workflow-publication.md) describe the final behavior;
the completed checklist below records the earlier extraction.

- [x] Move project details into `WorkflowProjectSummary.tsx` at the top of the
      project context menu; remove the sidebar card and empty placeholder.
- [x] Resolve the clicked project by its tree path, preserve its live status and
      reference details, and keep Settings and dirty-open-project Save ownership.
- [x] Keep the editable Newer comparison projects accessible through the same
      menu while frozen Older projects remain read-only.
- [x] Limit the menu to 75% of the sidebar maximum (currently 420px), wrap long
      names, and keep the menu within narrow/short viewports as metadata loads.
- [x] Retain gray/green/yellow summary fills without colored outlines. Show only
      live endpoint/web-app details, prefer the published endpoint name, ignore
      draft-only apps, and omit the graph/node/web-app count line.
- [x] Label the statistics action **Run statistics** with an unframed rising
      line-chart icon, retaining the inspection group and project targeting.
- [x] Use filled green/yellow publication pills with dark text across the menu,
      project settings, recording project info and Published catalog.
- [x] Update the existing browser journeys for menu-based Settings/Save and use
      actual tree/tab selection assertions after removing the persistent card.

Local validation covers the production web build, the focused 28-journey menu,
editing, comparison, reference and settings pass, plus the later layout/count and
filled-pill checks. The final entry-point checks also pass, including deleting
and saving the final graph, delayed saves, modal focus, selection, remote renames,
conflict controls and development refresh after a failed save. The isolated
graph-deletion fixture now mocks hosted bootstrap; development-refresh checks run
against the development server, which provides the required build-event stream.
The CI inventory loads 394 tests in 42 files, and import boundaries, test style,
documentation links and formatting pass. These results do not claim a cloud
rollout or a complete CI run. Recording formats, database and production
recompression remain unchanged.

## Project details and sub-run sorting (2026-11-26)

- [x] Split run and sub-run metadata into **Project name** and **Path**. Hide the
      terminal project-file extension in cards and the sidebar; preserve the
      recorded metadata and fallbacks for older records.
- [x] Add independent **Chronological** (default) / **Project name (A–Z)** order
      for each expanded family with multiple children. Equal names retain
      chronological/recording-ID order; primary pagination is unchanged.
- [x] Put **Sub-run sorting** in its own stable measured row above the children,
      with its label beside the controls. Retain the choice across collapse and
      virtual scrolling, without fetching metadata again or opening a replay.
- [x] Draw the green connector only beside actual sub-runs, continuously across
      their gaps, ending at the last card. Keep the sorting row free of that line.
- [x] Declare the existing `@types/react-window` dependency in the web package so
      focused compilation no longer needs a declaration-path workaround.

The 19 hierarchy/presentation unit cases pass. The initial complete 95-case
browser run passed before the header refinements; 32 affected cases passed after
moving the header, then six final desktop/narrow and multi-page cases passed
after compacting the controls and joining the connector. The final checks include
label spacing, line continuity and its end position, alphabetical/chronological
switching, keyboard use, retained selection, virtualization and request counts.
Build, scoped TypeScript, runtime/browser lint, formatting and documentation links
pass. These are local checks; recording storage and deployment are unchanged.

## Recording card diagnostics and layout (2026-11-26)

- [x] Keep the timestamp, project name and endpoint/called graph visible. Put the
      formatted duration at the top right and omit the default **Succeeded**
      pill, preserving failure, suspicious and nonterminal status indicators.
- [x] Align the continuous green connector with primary cards' left edge. Keep
      only the small connector gutter and remove the `Sub-run` timestamp prefix.
- [x] Use a visible three-dot **Recording actions** menu at the bottom right.
      **Show/Hide diagnostic details** comes first; a separated red **Delete**
      action is last. Preserve keyboard navigation, Escape/outside dismissal,
      focus return and deletion/playback locks.
- [x] Position the menu trigger outside normal flow so it adds no card height or
      bottom padding. Keep text, Copy and family controls clear of its hit area.
- [x] Show **Path** and the Subgraph-only **Execution correlation ID** in the
      requested diagnostic region. Preserve extension removal, legacy metadata
      fallbacks and exact ID copying with success/failure feedback.
- [x] Share clipboard copying with Published endpoints/apps. Keep the HTTP
      fallback within the active dialog, clean up its temporary field and restore
      focus, including after denied copying.
- [x] Leave 32 px after the final expanded child before a following primary or
      context row, and 8 px elsewhere. Stop the connector at the last child card.
      Invalidate the preceding virtual offset when its successor changes while
      retaining the base card measurement.
- [x] Preserve grouping, sorting, pagination, confirmed-deletion reconciliation,
      replay ownership, request cancellation and stored recording identities.

The menu follows its anchor during automatic virtual-list scrolling. Enabling
scroll dismissal closed it immediately in the narrow sorting journey; the normal
Escape/outside-click behavior passes that regression without changing timeouts.
Browser checks compare card height with and without the trigger and verify
wrapped text, Copy and family controls remain unobstructed. The suite also covers
menu-based deletion, pending-operation locks and all existing playback journeys.

Final validation: the web package test command passes 292 unit tests and 39
development/production runtime tests. All 96 headless browser cases pass against
the built frontend: the complete 95-case recordings suite and the Published-items
clipboard journey. Scoped TypeScript/lint, code formatting, import boundaries,
test style, package-version consistency, documentation links and whitespace
checks pass. The browser runner exits and releases its preview port normally.
These are local checks; no deployment or hosted performance result is claimed.

## Retained sorting and status presentation (2026-11-28)

- [x] Keep each family's sorting choice beside expansion in the modal's scoped
      state. Temporary dismissal and replay opening retain both without new
      metadata requests; explicit close and a new result view reset them.
- [x] Put visible status badges immediately before the timestamp on the same
      header line. Keep the default Succeeded badge hidden, duration at the top
      right, and long labels clear of the action menu on narrow cards.
- [x] Display the stored `suspicious` status as **No final result** in cards and
      playback, with **The run ended without a confirmed final result.** as the
      default explanation. Preserve storage values, outcome classification,
      filters and the separate **Outcome unavailable** fallback.
- [x] Extend the existing sorting, card-layout and playback regressions instead
      of adding duplicate journeys. Cover empty and null outputs in the existing
      presentation tests; neither alone changes a successful outcome.
- [x] Use the shared sign-in helper for playback fixtures on protected local
      stacks. Keep authentication, timeouts and playback safeguards unchanged.

The sorting regression reproduced the reset while the family stayed expanded.
After the fix it verifies both the selected control and actual child order,
unchanged request counts after dismissal/reopening, and chronological defaults
in a new session. The shared layout assertion covers primary and child cards,
including nonterminal statuses on narrow screens. The legacy playback journey
checks the new label in both the list and the opened recording.

Local validation includes the 20 hierarchy tests, four App presentation/capture
tests, focused retention/header browser journeys and all six playback-history
scenarios. App and scoped UI/test type checks, lint, desktop/CLI builds,
formatting, import boundaries, test style and documentation links pass.
The protected-stack playback fixture initially stopped at the sign-in screen;
the shared sign-in step fixes that setup gap.
No deployment or production performance claim is included.
