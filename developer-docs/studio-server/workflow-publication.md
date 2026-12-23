# Workflow publication

A saved project has a draft revision. You can publish a workflow endpoint,
one or more web apps, or both. Each binding selects its own revision.
Saving a new draft does not redirect published traffic.

| Task | Start here |
| --- | --- |
| Review a change | [Stored settings](#stored-settings-model), [status](#status-model) and [publishing](#publish-flow) |
| Publish a browser UI or change who can use it | [Web apps](#web-app-publish-flow) |
| Diagnose a request | [Route resolution](#endpoint-resolution), [HTTP contract](#http-execution-contract) and [authentication](access-and-routing.md) |
| Restore or compare a release | [Revision history](#published-endpoint-revision-history) and [frozen endpoint releases](#frozen-endpoint-releases) |
| Move or remove projects | [Project lifecycle](#project-rename-move-and-delete-behavior) and [bundles](project-bundles.md) |
| Find a run | [Recording browser](recording-browser.md), [search and statistics](recording-search-performance.md) and [durability](recording-durability.md) |

## Reviewing a publication

Project Settings separates the endpoint, web apps, model suspension,
revision history and deletion controls. Check the [Node library transfer
and save rules](development.md#node-library-transfer-and-publication-validation)
when changing linked definitions.

Project Settings keeps its reviewed snapshot, editable drafts and server draft
baselines together in `dashboard/useProjectPublicationReview.ts`. The public
`useProjectSettingsActions.ts` facade retains validation, mutation busy flags,
confirmation, release review and deletion. Background tree refreshes must not
approve new draft content. Initial reads depend on the captured project identity
and path, not the parent's changing `onRefresh` callback or the form's values.
Opening, explicit review and mutation follow-up reads share one current read
identity within the modal's project/path owner. Starting a newer read or accepting
a mutation result retires the previous read; an uncertain result retires it and
requires fresh review. A retired read cannot replace newer tokens, clear
uncertainty, report an obsolete error, or settle a newer read's loading state.
Closing the modal or changing its project retires the whole read owner. HTTP
requests themselves are not aborted. Uncertain mutations still refresh the
project tree even if their settings owner has retired.

The library controller refreshes an open settings modal from the current tree
only if the captured modal snapshot still owns its state. A pending tree effect
must not reopen a closed modal or replace a newer project selection. The browser
regression exercises Close at the tree-commit boundary, then another project's
settings and unsaved draft; the delayed-read case separately covers retired
publication responses.

`projectPublicationReview.ts` shares field-agreement and returned-publication
checks; `projectSettingsForm.ts` owns email-draft parsing and dirty-field merging.
Field agreement alone does not authorize publishing or restoring: callers retain
their path, owner, token-presence and canonical-version checks. History has its
own review lifetime and restore receipt validation. Keep its busy state through
the restored project's refresh and the settings review callback.

The web test
command includes `check:project-publication`, which also type-checks the shared
publication fixture, and the pure policy tests. Both
`project-settings-modal.spec.ts` and `published-revision-history.spec.ts` belong
to the ordinary editor CI selection; their API fixtures reject unhandled
mutations and cannot use an ambient server. Their shared snapshot builder preserves
missing/invalid tokens for negative cases; fixture requests must identify the
project they actually own. Recovery checks wait for usable controls, not only a
status label that may already have been displayed.

Publication and saved-version HTTP routes live in
`routes/workflows/publication-http.ts`, registered directly on the parent workflow
router with its existing parser and middleware order. Publication services, reviewed-state policy and
storage transactions remain unchanged.

Project and saved-version downloads share the attachment-header encoder in
`workflow-download.ts`. It keeps an ASCII fallback and an RFC 5987 UTF-8 filename;
apostrophes and parentheses are percent-encoded so Unicode names survive browser
downloads even when they contain punctuation.

See [server architecture](architecture.md#where-a-request-runs) for
profile ownership. [Comparing bundles](project-bundles.md#comparing-bundles)
changes neither the active publication nor its captured content.

## Endpoint responses and async completion

Published, internal-published, and latest workflow endpoints enable Core's
`returnWhenGraphOutputsReady` mode. They send the immutable foreground output
snapshot once the foreground scheduler settles, without waiting for root-owned
Start Async Branch work. Merely assigning every Graph Output is not sufficient:
other foreground work and required Watch/Stop boundaries must settle too.
Core also permits an early response while a Watch without a Stop drains, because
that Watch cannot release additional foreground work through a Stop boundary.

`executeWorkflowEndpoint` awaits the session in the original request handler.
The active HTTP execution registry and retained parsed body remain owned through
settlement, even after a reply or disconnect. Shutdown drains the registry and
aborts unfinished branches at its deadline.

With enforced admission, a hosted endpoint can reply as soon as the worker
confirms the graph has finished. The API releases both the pool admission and
the published execution permit before sending the result. A replacement can
then enter the [bounded pool](adaptive-execution-pools.md#policy-and-invariants)
while the original worker still owns its capture. That worker stays busy
through transfer, credit return and accepted service calls. Only then can
another graph use it. The handler still offers the capture to the
[recording owner](recording-durability.md#numeric-bounds) and reports failures.
Sessions without a separate worker to retain the capture defer a completed
graph's reply until handoff and permit release.

An early output with an active branch or watch sends the response immediately
and keeps its execution permit. New arrivals above the active limit still get
HTTP 429. A completed response never waits for recording storage and stays
successful even if recording fails. Under sustained load, [a successful run
can lack a replay or be absent from history](recording-durability.md#when-execution-outpaces-recording).

The response's `durationMs` and `x-duration-ms` measure the HTTP request from
its entry through response encoding, including work before processor startup.
An isolated worker encodes the response at foreground readiness. The client
also observes transport time. Recording settlement can continue after delivery.
The optional `x-workflow-execute-ms` header measures processor execution through
foreground output readiness. These request and processor windows must not be
compared to each other as though they share a start time. Telemetry and returned
cost describe work observed by response publication. The server offers each
completed capture once for persistence. Replays include tail events, final status, and
full execution duration.
Late failures are logged with correlation and endpoint identity. A saved
recording reflects the failure even if the caller already received a successful
response. Pre-response execution failures retain the existing HTTP error
handling. Response serialization/transport
failures must not prematurely release a running processor. Recording-disabled runs
still retain the same execution ownership.

This is process-owned continuation, not durable job delivery. A crash or forced
termination can interrupt remaining side effects. Required work must stay on the
foreground path or use a separately durable job service. No authentication,
publication resolution, storage schema, or execution-capacity bypass is added.

Use `workflow-response.test.ts` for response handling and
`latest-workflow-remote-debugger.test.ts` for the debugger path. The following
suites exercise process and storage behavior.

- `yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/workflow-async-process.test.ts`
  starts isolated API processes through the real `server.ts` entrypoint. It checks
  foreground errors, response-writing failure with and without disconnect,
  concurrent request/recording isolation, and shutdown both within and beyond the
  grace period. Persisted metadata is inspected after process exit, proving that
  shutdown drained recording persistence. On Windows the fixture delivers SIGTERM
  through Node's signal event, invoking the installed production shutdown handler.
- `yarn workspace @valerypopoff/rivet-studio-server-api run test:async-managed`
  creates disposable loopback PostgreSQL and release-pinned MinIO containers,
  migrates a fresh database, and exercises all three endpoint families through
  the same real API process fixture. It reads and replays the persisted object
  artifacts, including late failure. No deployment database or bucket is accepted.
  This command is included in CI deployment contracts and requires Docker.
  Its MinIO default matches the managed-services Compose and Kubernetes fixtures:
  a release-and-digest-pinned community-built image from Docker Hub. The test
  uses an unprivileged, container-local data directory; the managed API creates
  its own bucket. The external image pull remains required for a fresh Docker
  host, and a failed pull is an infrastructure failure before API assertions run.
  `RIVET_ASYNC_TEST_MINIO_IMAGE` can select a locally cached image by digest when
  the registry is unreachable; this affects only the disposable test service.
- `PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe workflow-async-recording.spec.ts`
  uses the hosted UI and a disposable API. It receives the full HTTP response
  while the async HTTP Call is gated, releases the branch, and opens the resulting
  recording to display its final Text output. API requests are forwarded to the
  fixture; project contents, recording metadata, and replay artifacts are real.

The shared process fixture clears inherited Rivet settings and uses temporary
filesystem roots. It bounds startup, RPC, and cleanup waits, and only kills its
own child process if graceful cleanup fails. It adds no production hooks or
detached execution registry. The managed test removes only its own containers.
Run `yarn test:style` before these suites and keep the full Core early-output
regressions as the authority for Watch/Stop readiness. No Kubernetes rehearsal
is required for this feature.

## Concepts

- **Saved draft** is the editable workflow's current revision. Its project and optional dataset are immutable blobs selected together.
- **Published endpoint** selects a revision and a public name independently of subsequent saves.
- **Published web app**: one `Project.uiGraphs` entry pinned to a frozen project snapshot and exposed as `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/<slug>`, with a companion `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/<slug>` route that serves the latest saved draft for the same published app slug
- **Published endpoint revision history**: every successful endpoint publish creates a durable downloadable history entry for that project's endpoint
  - a `workflow_published_versions` row points to the published revision and its captured release when available
  - version stars are stored on the version metadata/row, so starred history survives browser reloads and server restarts
  - version comments are stored on the same version metadata/row, so operator labels survive browser reloads and server restarts
- **Recording history** uses PostgreSQL `workflow_recordings` rows and recording and replay blobs in object storage. Recording retention is independent of published version history.

## Stored settings model

Project Settings exposes the following publication fields.

- `endpointName`
  - the editable draft endpoint name shown in the UI
- `publishedEndpointName`
  - the endpoint name currently exposed by the public routes
- `published_revision_id` and `published_version_id` on the workflow row select its active endpoint revision and history entry.
- `lastPublishedAt`
  - ISO timestamp of the last successful publish operation
- `publishedWebApps`
  - array of published web-app entries keyed by `uiGraphId`
  - each entry stores an opaque app-binding ID, the web app display name, public slug, published snapshot id, publish timestamp, and optional OAuth allowed-email list
- `publicationVersion`

  - decimal string backed by a PostgreSQL `BIGINT`, initially `0` for existing projects. It increments once per committed publication, access or restore command.

- Project responses use `settings.status` for the endpoint alone and
  `settings.publicationStatus` for the combined endpoint and web-app state.
  Unpublishing an endpoint leaves independently published apps intact. Its
  endpoint status becomes `unpublished` even when the aggregate remains
  `published` or `unpublished_changes`. Use `status` for endpoint actions
  and migration checks, and the aggregate for project-tree coloring.

- Unpublish all active endpoints and web apps before deleting a project.
  Retained history alone does not prevent deletion. Ordinary folder deletion
  requires an empty folder.

- The active-project web-app badge includes still-published apps whose UI graph
  has been removed from the draft; a failed status read is shown as unavailable,
  not as “none.” The tree and active-project panel share the same aggregate
  fallback, preserving web-app freshness from compact metadata even when the
  aggregate field is absent or the detailed status request fails. The recordings
  picker uses the published endpoint name when present rather than a renamed,
  unpublished draft name; each recording retains its own historical endpoint
  identity.

  Regression coverage lives in `managed-mappers.test.ts`.
  Headless browser coverage lives in `project-settings-modal.spec.ts`,
  `workflow-library-layout.spec.ts` and `run-recordings-modal.spec.ts`. The
  compact-status fallback has a pure regression in `published-items.test.ts`.

- Endpoint access help reads "Changes take effect immediately". This is concise
  UI copy only: access changes still apply to both endpoint routes without
  publishing draft changes. The segmented control says "External"
  rather than "Public" because it controls network reachability, not whether
  callers need a bearer key. The "Endpoint access" tooltip points to the
  separate `Settings` -> `Endpoints` -> `Access control` setting.

- All HTTP commands that change executable publication or access require a
  `preconditions` object with `expectedProjectId` and
  `expectedPublicationVersion`. Endpoint and web-app publish additionally
  require `expectedDraftRevisionId`. Restore checks the reviewed project ID and
  publication version. The backend uses one discriminated command contract for these
  actions; its exhaustive command policy requires a deliberate classification
  whenever a new action is added. The draft-token requirement is defined once
  for commands that replace executable content. `publication-storage.ts` captures
  the reviewed request before acquiring the publication repository. Unsupported
  commands fail before acquisition. Missing tokens return 400 even for direct
  in-process backend callers.
  The former endpoint
  `settings.expectedRevisionId` is accepted temporarily at the HTTP edge for
  older clients only when it matches `preconditions.expectedDraftRevisionId`;
  the repository only receives the canonical preconditions. New clients omit it. The
  authoritative Project Settings read is
  `GET /api/workflows/projects/web-apps`, which returns these three current
  values, the full endpoint project/settings view, and the web-app rows in one
  coordinated snapshot. The modal renders endpoint settings from that view,
  not from an independently refreshed tree item. The tree also exposes the
  publication version but does not silently re-arm an open modal. During a mixed-version
  Kubernetes rollout, a new browser disables publication against an old API
  that omits these tokens; an old browser receives 400 from a new API. Reload
  after rollout rather than permitting an unchecked publication.
- The managed service locks the workflow row and compares the project ID,
  publication version and, for draft publication, draft revision inside the
  transaction. A mismatch returns 409 with
  `publication_project_changed`, `publication_draft_changed`, or
  `publication_state_changed` before creating snapshots, changing rows, or
  emitting a tree invalidation. Slug/name collisions remain separate conflicts.
  Direct test and maintenance callers must obtain the same coherent settings
  snapshot and pass its tokens; there is no implicit trusted-caller bypass. The
  benchmark fixture and deployment smoke/release/capacity gates use the same
  command and draft precondition as the editor.
  `web-app-publication-drafts.ts` validates slug, selection and email edits.
  The shared publication policy trims, lowercases and deduplicates addresses.
  Omitting the email list on republish preserves the app's current list after
  the reviewed-state check. An explicit empty list clears it.

  For example, an endpoint publish client must first read that snapshot and
  send its tokens unchanged with the reviewed endpoint name:

  ```json
  {
    "relativePath": "example.rivet-project",
    "settings": { "endpointName": "example" },
    "preconditions": {
      "expectedProjectId": "<projectId>",
      "expectedDraftRevisionId": "<draftRevisionId>",
      "expectedPublicationVersion": "<publicationVersion>"
    }
  }
  ```

  Do not substitute tokens from an earlier tree read. The candidate-image,
  managed-release, and published-capacity deployment smoke callers also fetch
  the coherent snapshot before publishing. The managed release gate races two
  access updates against one PostgreSQL publication version and requires one
  success, one `publication_state_changed` response, and exactly one version
  increment.

- The modal pins the read snapshot. A stale response keeps unsaved endpoint,
  slug, and allowed-email drafts, disables further publication commands, and
  offers **Review latest**. Only that explicit action refreshes both the
  publication read and project tree before retrying; no automatic retry or
  passive tree update approves another administrator's changes. On review,
  untouched web-app fields adopt the latest server values while locally edited
  fields remain intact; removed web-app fields are dropped. After a
  successful access-only command whose response reveals a newer graph draft,
  the modal shows the committed access change but keeps publishing disabled
  until that graph draft is reviewed. The browser also requires a successful
  command response to advance the canonical decimal publication version by
  exactly one; a malformed, unchanged, or nonsequential version cannot re-arm
  publication. A response for a different project path is rejected as well.
  An incoherent settings read is discarded without replacing locally edited
  web-app fields. After a successful web-app command, the follow-up read re-arms the modal only if it
  still matches the command's returned project, draft, and publication version
  **and** the draft revision the user reviewed before the command. Endpoint
  access and unpublish responses likewise advance only the publication token
  when the reviewed draft is unchanged; an intervening colleague's save requires
  review. A network or tree-refresh failure after a successful mutation preserves drafts and is
  reported as a refresh failure, not as a failed publication. Endpoint commands
  and published-version restore likewise require a complete, advanced version
  token in their success response before permitting another command; an
  incomplete response requires explicit review. Published-version restore uses
  the same version checks and explicit review behavior.

- publishing updates both `endpointName` and `publishedEndpointName`
- publishing also updates `lastPublishedAt`
- unpublishing clears only the `published*` fields and keeps `endpointName` as the saved draft/default
- publishing or unpublishing workflow endpoints does not remove independently published web apps
- publishing or unpublishing a web app does not change workflow endpoint publication state
- that saved draft endpoint does not keep either public execution route open after full unpublish
- fully unpublished saved draft endpoints do not reserve the endpoint name; another workflow can publish on that endpoint, and the old project must choose a free endpoint before republishing
- unpublishing keeps `lastPublishedAt`, so the UI can still show when the project was last published once it becomes published again
- endpoint lookup is case-insensitive, but the stored/public casing is preserved

## Status model

Each project has a derived status:

| Status                | Meaning                                                                           |
| --------------------- | --------------------------------------------------------------------------------- |
| `unpublished`         | No published endpoint is currently active                                         |
| `published`           | The published and draft revisions match and their normalized endpoint names agree |
| `unpublished_changes` | An endpoint is active and its revision or normalized name differs from the draft  |

`managed/mappers.ts` derives endpoint status from the workflow row.

The dashboard does not maintain its own separate optimistic publication-status model after save. It refreshes `/api/workflows/tree` and uses the API's derived status.

Tree statistics live on immutable `workflow_revisions` rows. The tree lazily
backfills older revisions that lack statistics. It uses revision identity and
endpoint names to determine publication status independently of those counts.

### Project Settings

- `Published` and `Unpublished changes` show `Last published at ...` directly beside the status pill
- `Unpublished` does not show that line and instead shows `Workflow is not published as endpoint.` in the same secondary status-text size and vertical alignment
- the `Endpoint` tab always shows one compact endpoint row with a non-editable base path prefix, editable endpoint slug, and no extra visible field label; `Publish` creates the first workflow endpoint, while `Update` republishes unpublished changes or applies an endpoint slug change
- `Unpublish` sits next to the workflow endpoint row whenever the workflow is currently published or has unpublished changes
- `Delete project` appears only in the `Danger zone` tab, with an irreversible-deletion disclaimer; it is enabled only when verified publication details confirm the workflow endpoint is unpublished and no web apps remain published. Failed or incoherent publication reads keep deletion disabled until an explicit successful review; stale tree metadata alone is not sufficient. When deletion is blocked by publication, the unpublish prerequisite message appears below the delete button. `Published endpoint revision history` is a separate tab, not an Endpoint footer button or nested modal.
- endpoint validation in the dashboard mirrors the server: only `Published` and `Unpublished changes` projects reserve endpoint names; fully unpublished projects may keep a saved draft endpoint without blocking another project from publishing there
- Project Settings has `Endpoint`, `Web apps`, `LLM profile suspension`, `Decision AI profile suspension`, `Published endpoint revision history`, and `Danger zone` tabs. The `Endpoint` tab owns normal endpoint publication. Its endpoint help always describes the currently saved publication until the user clicks `Publish` or `Update`. Endpoint and web-app slug validation errors render directly below their slug controls, before any publication URL/help text. The `Web apps` tab lists `Project.uiGraphs` when present, shows `No web apps in the project.` when there are none, shows `No web apps are published.` above the available list when none are published yet, and lets each web app publish, update, or unpublish its own compact prefixed slug row under `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}` without requiring or changing the workflow endpoint publication. Once a web app is published, the displayed `/apps/<slug>` path is a link that opens in a new browser tab using the current Rivet server origin; the `/apps-latest/<slug>` latest-draft link is shown only while that app row is in `Unpublished changes` and the UI graph still exists in the current draft. The app's `Update` button remains disabled until the slug draft changes or the row reports `Unpublished changes`. In OAuth mode each row also has its own access controls. **Save access** changes access without republishing the app.

The Endpoint tab separates the access control from the route help with a thin divider. Internal-only access applies to both published and latest-draft routes: when the project has unpublished changes, the help shows the private latest-draft URL below the private published URL. Both URLs come from deployment configuration (`http://api/internal/...` in Docker Compose; separate control-plane and execution Service URLs in Kubernetes).

## Incoming project connections before deletion

The Danger zone lazily checks direct incoming connections through the authenticated, non-cacheable
`GET /api/workflows/projects/references?relativePath=...&projectId=...` endpoint. It lists referring project
names and folder paths, the source snapshot (saved draft, active published endpoint, or active published web app),
and the target choice (Saved latest, Published, or legacy `Project.references`). Summary extraction uses Core's prefab-aware
Subgraph traversal across all graphs, excludes disabled calls and the selected project itself, and deduplicates
repeated version choices within a snapshot. It does not execute graphs or scan archived publications, recordings,
unsaved browser edits, or transitive connections. It does not change publication status or block deletion.

Managed storage uses versioned reference summaries attached atomically to immutable revisions (schema 19).
The request joins current draft/endpoint/web-app pointers in one PostgreSQL snapshot, filters matches in SQL,
and downloads no project blobs. Missing/outdated/invalid summaries produce a prompt partial review with reasons
and checked-project counts. Existing active revisions are populated by the separately invoked
`yarn studio-server:workflow-references:backfill` command. Check the
[storage configuration for standalone commands](server-stack.md#standalone-storage-commands)
before running a backfill. Both standalone and replicated installations use
the workflow database and object storage in the installed settings. The command
writes its JSON coverage report to stdout and schema diagnostics to stderr.
Backfill runs only on explicit invocation.
Backfill retains PostgreSQL's exact previous summary value for conditional writes,
including literal JSON `null` and large numeric fields. Its final active coverage
determines readiness; earlier failed reads remain reported when a concurrent
writer has already repaired or retired the affected revision.
The managed lookup has a five-second budget, two admitted checks per process, bounded pool acquisition,
transaction-local SQL timeouts and connection disposal on cancellation. It returns at most 1,000 reference sites,
with a 2 MiB SQL matching-row budget; exceeding either reports `result-limit`, never a complete empty result.
Completeness describes committed revision contents, not a new integrity scan of every object in storage.

The check captures the requested graph IDs before waiting for storage.
Leaving Danger zone aborts the check. The five-second budget includes storage
initialization. The slot remains reserved until outstanding work
settles. Each statement checks cancellation before dispatch, including the
commit for a reference backfill. A cancelled transaction discards its connection.
A commit already sent can have an uncertain outcome and is never retried automatically.
A changed target returns 409. Busy or failed lookups return 503.
The UI offers retry and refresh. Review the result immediately before deletion
because other clients can change references after the lookup.

Serving requests use the index even when it reports incomplete coverage. Use
the explicit backfill or recovery tools to repair missing summaries.
`yarn workspace @valerypopoff/rivet-studio-server-api test:references-managed`
checks draft, endpoint and web-app callers in PostgreSQL, including their
versions and node locations. A fresh control API process exercises authenticated
GET and POST requests to `/api/workflows/projects/references` against the same
catalog. The probe reports the first graph request separately from 100 warm
requests. Database and OS caches may already be warm. The test counts reads
at the object store boundary and requires zero artifact reads.

## Incoming graph connections before graph/folder deletion

The editor uses `GraphDeleteConfirmModal` for individual graphs and folders that
contain graphs. Graph folders with no graphs anywhere in their subtree delete
immediately through the existing folder action, without mounting a dialog or
requesting a reference check. Count the full saved graph list, not the filtered
tree, so hidden and nested graphs still require confirmation. Empty subfolders
alone do not require confirmation.

The modal asks the optional Subgraph catalog host's `graphReferences` method before
enabling confirmation. Studio Server reuses the authenticated incoming-project
endpoint using a JSON POST body containing `projectId` and `graphIds` (plus an
optional `relativePath`). The JSON body avoids proxy URL limits for large folders.
The original whole-project GET remains supported. Filtered results
add `graphReferences`: caller project/path, source graph/node, caller snapshot and
target version. Without a graph filter, the old project-level response remains
unchanged apart from optional coverage diagnostics. Stable-ID lookup rejects ambiguous identities.
The server queries indexed revision summaries without executing graphs.
An advisory extraction failure does not prevent saving a project.

Core's `listProjectGraphCallSites` resolves prefab instances and explicit external
Subgraph/legacy-alias calls, excluding disabled nodes. Unresolved Library node
instances are skipped: a missing definition is not evidence of a graph call and
must not make this advisory incomplete or hide known callers in the same project.
This rule applies to both the server scan and open editor snapshots. It does not
repair missing definitions or change execution behavior; malformed projects,
storage failures, identity mismatches and scan limits still produce incomplete results.
The index covers saved drafts and active endpoint and web-app publications.
It excludes datasets, recordings, archived history and transitive callers.
Input is capped at 500 graph IDs and results at 1,000 sites. Unreadable callers
and exceeded limits yield incomplete results while preserving verified sites.
The modal retains its 35-second watchdog and explicit retry.
After ten seconds of a pending check, its danger action becomes an enabled **Delete anyway**
and warns that the check is still running. The request continues, and results received before
confirmation still update the review. This applies to graph and graph-folder deletion.
Cancel/reopening and **Check again** start a fresh ten-second wait; completion and disposal
clear both timers. Confirming the override closes the dialog and aborts the pending check.
Managed partial results describe missing/outdated reference indexing, invalid projects, or result limits,
along with checked/total project counts. Graph and project-level extraction failures are independent:
only the requested component determines caller coverage. Target validation checks its identity rather
than its outgoing calls. PostgreSQL-incompatible text in advisory fields cannot make project saves fail;
the affected summary component is marked unavailable while the original artifact is preserved.

Dirty/unknown-save-state open editor snapshots add callers without hiding saved
or published ones. While the server scan is pending, failed or incomplete, clean
open snapshots also contribute known callers; a failed request must not hide
references already available in the editor. After a complete server scan, clean
snapshots are omitted to avoid redundant saved-draft entries. Library callers use
the effective Library definition's current node title, not an instance's stale
stored title. Another user's unsaved browser edits cannot be inspected.
Hosts without this method label their open-project-only scope; an older server
without graph-detail support is an unavailable check, not a false empty result.
Errors and partial results warn explicitly. Known references or incomplete checks
are grouped in one red (`--error-dark`) block with white text, including caller
details, target-version guidance and any scan failure/incomplete message. The
deletion prompt and point-in-time disclaimer stay outside that block. Clean
results and short pending checks do not render an empty warning block.
Known references, incomplete checks and the pending override use **Delete anyway**; Cancel/disposal
abort stale requests. Project identity and
folder membership are rechecked before applying the reviewed deletion.

Saved-latest callers can fail after the target draft deletion is saved. Published
targets retain the existing graph until the target publication changes; published
callers can themselves choose Saved latest. This advisory is not an atomic lock
or cascade. Existing local/web-app and running-graph hard guards remain, with the
live active graph overlaid for unsaved local callers. Local reachability does not
mistake an external Subgraph's coincident graph ID for a current-project reference.

Graph deletion coverage spans `ProjectGraphCallSites.test.ts`,
`project-reference-summary.test.ts`, `managed-reference-index.integration.ts`,
`api-profile.test.ts` (HTTP authentication and bounded JSON validation),
`useDeleteGraph.test.tsx`, `graphReachability.test.ts`, `graphDeletion.test.ts` and
the CI-enrolled headless `graph-deletion-references.spec.ts` observer.

## Publish flow

1. User sets an endpoint name and clicks `Publish`.
2. Server validates the name:
   - non-empty
   - letters, numbers, and hyphens only
   - unique across active published and latest endpoint identities, case-insensitively
   - the saved project has a selected Main Graph that still exists
3. The server rechecks the reviewed project, draft and publication identity
   while holding the workflow lock. It captures the selected release and
   writes a new `workflow_published_versions` entry.
4. The transaction updates the active revision and version pointers. Project
   and dataset blobs remain attached to their immutable revision. Earlier
   entries remain available in published history.

## Web app publish flow

Rivet web apps are stored in project YAML under `Project.uiGraphs`. They are published separately from workflow HTTP endpoints:

1. Project Settings loads the project's web-app list from `GET /api/workflows/projects/web-apps?relativePath=...`.
2. The user assigns a slug for one or more web apps. Slugs allow letters, numbers and hyphens. The dashboard reserves `auth` and all saved web-app slugs in the project before suggesting URLs. Editing another row's slug leaves its current URL reserved until the update succeeds.
3. The dashboard posts `{ relativePath, preconditions: { expectedProjectId, expectedDraftRevisionId, expectedPublicationVersion }, publications: [{ uiGraphId, slug, allowedEmails? }] }` to `POST /api/workflows/projects/web-apps/publish`, using the reviewed settings snapshot rather than a later tree item.
4. The server validates that every `uiGraphId` exists in the current saved project, that every slug is globally unique across published web apps case-insensitively, and that `auth` is not used as an app slug because `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/auth/*` belongs to OAuth callback/logout routes.
5. The server pins the selected web apps to the current saved project snapshot/revision and exposes each as `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}/<slug>`.
6. The same published app slug also opens `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}/<slug>`, which serves the latest saved draft/current server-side project for that app's UI graph.

Multiple web apps from the same project can be published at once. Republish replaces only the selected UI graph publications. Other apps keep serving their pinned snapshots. Unpublishing one app leaves other apps and the workflow endpoint intact. If a UI graph is removed from the draft, its published snapshot stays live. Project Settings still lets you change its access or unpublish it. Restoring the graph is required to change its slug or republish.

In OAuth mode, **Project Settings → Web apps → Allow public access** lets anyone with the published link open the app and run its actions without signing in. This includes actions that consume paid services. Review the published graph before enabling access. The checkbox hides **Allowed emails** and keeps the addresses. Choose **Save access** for an existing publication or **Publish** for a new app. Uncheck it and save to restore the email restrictions. An empty private list denies all OAuth users.

The API stores the exact marker `*@*` alongside normalized addresses in
`workflow_web_apps.allowed_emails`. Only the published route honors it. The
latest draft still requires an allowed address under OAuth. The marker has
no effect on the workflow endpoint, dashboard, other apps or server-wide Key
and No gate modes. The list stays out of `.rivet-project` YAML.

The dashboard and API share email normalization and validation in
`studio-server-shared/workflow-types.ts`. Entries are trimmed, lowercased
and deduplicated in first-seen order. Use the checkbox for the public marker.
Publishing an existing app without editing access omits `allowedEmails` and
keeps the saved list. An explicit `[]` clears all grants. Each entry in
`PATCH /api/workflows/projects/web-apps/access` requires an explicit list.
That operation changes access without creating a snapshot or revision.

Before making an app public, review everything the graph sends to the browser. This includes UI text and defaults, output bindings (including bindings to all outputs), Chat responses and any enabled response inspection, progress messages and browser storage writes. Treat visitor inputs and browser storage as untrusted. Keep credentials and authorization decisions on the server.

For public access under OAuth, HTML and `app.json` omit server-supplied literal button inputs. Both action transports use the saved graph to resolve inputs and validate bindings. The compatibility HTTP response keeps `outputs: {}` and returns the mapped state and storage changes. Other access modes keep the existing HTTP output contract.

Each web app row has its own publication status, independent from the workflow endpoint status:

- `Not published` means there is no web-app publication for that `uiGraphId`.
- `Published` means the latest saved draft project plus dataset matches the web app's pinned published snapshot/revision.
- `Unpublished changes` means the latest saved draft project plus dataset differs from the pinned web-app publication. This includes the case where the published UI graph was removed from the current draft; the row remains visible for unpublish, but cannot be republished until that UI graph exists again.

The comparison intentionally ignores the web-app slug and the workflow endpoint name. Renaming a web-app URL slug is an endpoint update, while `Unpublished changes` tracks whether `/apps/<slug>` and `/apps-latest/<slug>` would run against different saved project/dataset content. Publishing or unpublishing the workflow endpoint does not change web-app row statuses unless it is accompanied by an actual saved project/revision change.

A published app serves its selected revision under `/apps/<slug>`. The
corresponding `/apps-latest/<slug>` reads the latest saved draft. Unsaved
editor changes stay in the editor. Route prefixes are configurable. See
[web app requests](access-and-routing.md#published-rivet-web-app-contract)
and [login and logout](access-and-routing.md#web-apps).

### Action lifetime and revocation

Access updates affect only the app bindings in the request. Omitted apps keep
their lists and public flags. Test two apps on one project and check both the
new HTTP requests and the sockets that were already open.

An accepted action can finish on its pinned graph after publication access
changes. Once a socket loses access, it stops receiving progress, replay and
terminal results. New start, cancel and resume operations fail with
`access_revoked`. Only the [browser storage exchange](web-app-browser-storage.md)
for already accepted work can continue, provided the original credentials
are still valid. An idle revoked socket closes immediately with code `1008`.
Otherwise it closes after the last accepted action finishes.

Check [socket authorization](access-and-routing.md#web-app-action-sockets)
for revalidation and failure handling, and [the gateway](../HOSTED-WEB-APP-CONTRACTS.md#long-running-websocket-actions)
for transport ownership. When testing a change, remove one user and retain
another, then turn off public access with an anonymous page open. Verify
revocation on a different execution replica from the one that received
the policy update.

## Save flow after publish

1. User saves the project in the editor.
2. The save path compares the saved project state with the currently saved draft state and, when relevant, the published state.
3. The save path persists the updated project state, or reuses the existing saved revision/state when the save is a no-op.
4. The editor emits `project-saved`.
5. The dashboard refreshes `/api/workflows/tree`.
6. The sidebar updates from the API's derived status.

That means:

- saving a published project with real saved changes transitions to `unpublished_changes` once the refresh returns
- saving a published project with no actual saved changes stays `published` and does not briefly flicker to `unpublished_changes`

- the workflow tree/file name is the hosted project title source of truth; saving rewrites `data.metadata.title` back to the current tree name if the editor changed it, and the hosted editor calls `RivetWorkspaceHost.updateProjectMetadata(..., { persistedExternally: true })` after save so open editor title surfaces match the stored tree name without reopening the project. If a future wrapper-owned save flow needs to mark a canonical saved snapshot clean without changing title/description, it should call `markCurrentProjectClean()` or `markProjectClean()` after backend save success instead of touching Rivet's dirty-state atoms.
- a no-op save does not create a new draft revision
- if the saved contents match the published revision exactly, the save path reuses that published revision instead of creating a distinct draft revision that would incorrectly appear as `unpublished_changes`

## Dashboard project-tree synchronization

Open hosted dashboards keep their project trees synchronized for mutations made through Rivet Server. The API exposes an authenticated SSE invalidation stream at `GET /api/workflows/tree/events`. It sends an initial `tree-state` `{ epoch, revision }` token and a `tree-changed` token after each completed tree-affecting mutation. The notification deliberately contains no folder or project payload: every browser refetches the authoritative `GET /api/workflows/tree` response, which carries the same kind of token.

The server emits one invalidation only after a successful create, move, rename, delete, upload, duplicate, restore, save, publish/unpublish, or web-app publication/access mutation. Rejected and failed operations emit nothing. Each loaded dashboard document includes an opaque, in-memory client id in the `x-rivet-workflow-tree-client` request header; it is a refresh-deduplication token, not an authentication credential. The API reflects that id only in the event for the originating mutation, so the browser's existing local refresh remains authoritative and it does not schedule a redundant stream refresh for its own change. The id is not kept in `sessionStorage`: a tab opened with an opener may inherit a copy of that storage and must not suppress another tab's changes. Reloading creates a new id and obtains the current tree and stream state afresh.

The browser coalesces rapid remote notifications, keeps folders expanded when their IDs still exist, and defers reconciliation while the local user is dragging, while a drag/drop move request is still reconciling, editing a tree name, uploading, or waiting for another local tree action. A transient refetch failure leaves the visible tree intact and is retried in the background. Native `EventSource` reconnection plus the server epoch means a restarted API process causes connected clients to fetch a fresh tree rather than trusting an old revision.

Tree synchronization is intentionally content-non-destructive:

- A remote rename or move refreshes the sidebar, then reconciles every matching open editor tab by immutable project metadata ID. It updates the tab title and canonical path without reloading, merging, closing, or discarding the in-memory document, and shows the affected user a notification.
- A normal in-place Save carries the project ID. The server locks the workflow by ID and saves to its current path. A missing or ambiguous owner produces a conflict. Save As remains an explicit create-at-path operation.
- A differing opaque saved revision is a content conflict even if the same tree update also moves or renames the project. Every open matching tab, including a clean or inactive tab, receives a persistent **Reload** / **Keep mine** notification and remains untouched until the user chooses. A pure move/rename whose saved revision is unchanged only rebinds the tab. Reload explicitly fetches the saved project into that tab; Keep mine permits the next explicit in-place Save to overwrite the observed remote revision. The client blocks saving before that decision, and the saved revision is compared again immediately before the server write. A stale precondition is a conflict, never a duplicate or silent overwrite.
- A remote delete still does not reload or silently close an editor document. The dashboard explains that the unchanged document remains open; its subsequent in-place save fails instead of recreating the deleted project.
- This is not live graph collaboration and does not merge project content. Users still choose when to reload, save, or resolve content-level conflicts.
- Only Rivet Server mutations participate. Manual filesystem changes outside the server are not watched.

### Project conflict freshness and notification ownership

Content reconciliation starts with an editor bridge capture **before** fetching the tree. The capture identifies the current iframe instance, an observation sequence, and the generation of each open editable project. The editor claims each observation once before applying its revision or structural binding. A local save beginning or settling, loading/reloading, accepting a conflict, restoring a failed reload, or closing/rebinding the project invalidates older observations. Ordinary unsaved graph edits do not. Revisions remain opaque: an earlier revision may legitimately return after an intentional server restore.

The hosted IO provider fences the complete save preparation/request lifetime and always releases that fence in `finally`, including rejected requests and HTTP 409 conflicts. Projects currently saving or reloading are deferred independently of other open projects. Settlement requests a new capture and tree fetch. Remote reconciliation stays single-flight and coalesces retries; transport/bridge failures retry after the existing delay, while an active local operation wakes reconciliation when it settles. Completed-save notifications enqueue that same guarded owner; there is no independent delayed sidebar refresh to supersede its in-flight request.

Local bundle-membership changes, project opens and remote invalidations share
the same `useWorkflowLibraryTreeSync` capture → fetch → reconcile owner. To
request editor reconciliation, a settling local tree refresh only increments a
wake-up sequence; its cached
`allProjects` values are never paired with a newly captured revision context.
Fetches performed by the reconciler do not increment that local sequence, so
refreshing cannot recursively schedule another refresh. A failed local list
refresh still wakes that owner so membership can recover through its existing
fresh-fetch retry path. This prevents our own
save from briefly conflicting with the sidebar's pre-save revision while still
detecting a genuine later remote edit. Local conversion/moves continue to rebind
open bundle members without reloading or replacing their content. Every entry
point must preserve the capture-before-fetch contract: a fresh context does not
make cached data fresh. Toast delays or bypassing revision checks are not a fix.
A successful, non-superseded tree response also clears any earlier list-load
error, including recovery by a quiet background retry. A failed background
request retains the visible tree/error; merely starting a retry does not claim
recovery, and a stale response cannot clear the current error.

Queue coalescing preserves the newest tree hint and the requirement to reconcile
the editor independently. A reconnect `tree-state` hint must never downgrade a
forced content/membership check or its retry. If a capture, fetch or editor
application requests a retry, promote any queued hint to forced: the sidebar's
sync marker may already include that revision even though the editor rejected
its observation. Freshness of the list alone cannot acknowledge editor delivery.

The revision tracker owns conflict state. A valid observation matching the accepted revision clears an obsolete pending conflict; a repeated pending revision retains its conflict identity. Path rebinding does not authorize a differing saved revision: combined rename/move and content changes remain protected. The editor sends complete, versioned conflict snapshots to the dashboard. Every snapshot publication receives a new sequence, including presentation-only title updates that leave the conflict's `changeId` intact; the notice updates its displayed project without restarting the resolution action. A path move invalidates the old resolution identity and publishes the warning at the new path. Only snapshots from the current iframe instance with increasing sequence numbers can create, update, or dismiss warnings. A bridge timeout is an explicit retry outcome, never an authoritative empty list. Content and structural notices use neutral wording: the originating tree notification's browser ID does not establish who changed a particular project.

Reload and Keep mine carry the displayed conflict's opaque `changeId` as well as its project ID, canonical path, and revision. A stale decision cannot authorize a different conflict, even if a revision value later repeats. Reload keeps the warning and blocks saves while replacement is provisional; failure restores the original revision decision with a new runtime generation. Successful resolution triggers another reconciliation. Asynchronous button callbacks never dismiss a toast; the next authoritative snapshot owns dismissal, preventing an older callback from closing a newer warning. The server still checks the expected revision immediately before overwriting content.

Regression coverage lives in the hosted revision-tracker, conflict-notice, and editor-bridge tests (`yarn workspace @valerypopoff/rivet-studio-server-web test`). Run `PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe workflow-tree-sync.spec.ts` for controlled tree/save response races and real dashboard/editor notification behavior. The managed API tests cover compare-and-swap conflicts.

The browser suite forwards API traffic to a disposable server and uses the checkout's hosted UI (`PLAYWRIGHT_BASE_URL` may point to its Vite server). It controls response release and observes bridge/save completion, rather than assuming a delay proves a race. The two-browser tree-refresh fixture finishes both initial tree responses before mutating its shared tree, so a first load cannot masquerade as a remote refresh. A separate opener-cloned-tab fixture proves a second tab does not inherit the first dashboard's event-suppression identity. Coverage includes an old tree arriving after the save acknowledgement, a tree explicitly deferred while the save response is held, genuine remote edits (including a move with a differing revision), rejected saves without an event, failed reloads/fetches, late resolution acknowledgements, inactive tabs, iframe replacement, and old snapshot delivery after closing/reopening. A separate pair of browser request contexts exercises real API revision rejection: the stale writer receives 409 and the winning revision remains stored. This fixture does not use or modify an operator's existing workflows.

Post-save regressions hold the fresh tree response for both ordinary projects and
bundle members, settle prior editor commands with a serialized bridge round trip,
and inspect **every** conflict snapshot, not only eventual toast disappearance.
Our own save must never publish a conflict. A real edit arriving after that save
must remain visible across rechecks, and Keep mine must authorize only the shown
remote revision for the next save. Local folder conversion also verifies that
the open tab acquires its bundle binding without content reload or a false
conflict, including recovery after a failed local list refresh, with bounded
tree reads to catch recursive refresh scheduling. Initial list-load recovery
holds the background response until the error is visible, then verifies the
project list becomes usable without reloading the page or showing a conflict.
Completed-save notification coverage settles initial reconciliation before
adding a server-side project and sending the normal save acknowledgement, so
Save As/list refresh does not depend on an incidental revision-tracker wake-up.
Reconnect/retry regressions intercept one editor binding command before it is
applied and return a real `retry` acknowledgement. With the sidebar already
current, reconnect hints arriving both before and after that acknowledgement
must still produce the genuine remote-change controls through a fresh retry.

The Docker, development, and Kubernetes proxy templates define this stream as an exact authenticated `/api/workflows/tree/events` location before the generic `/api/` route. That location disables proxy buffering and uses long read/write timeouts so the stream is not delayed or cut off by ordinary API defaults. The notifier is intentionally API-process-local because the dashboard control plane is currently singleton. If control-plane API replicas become highly available later, replace it with shared fan-out (for example PostgreSQL `LISTEN/NOTIFY`) before claiming cross-replica tree updates.

## Unpublish flow

1. Server clears the current published pointer.
2. The server clears the active endpoint and published revision and version pointers.
3. The draft keeps its saved `endpointName`.
4. The saved draft endpoint no longer participates in endpoint uniqueness until the project is published again.

Unpublishing does not delete published version history. It closes the public/latest route lineage, but previous published versions remain downloadable from Project Settings. If a pre-history legacy project still has only a current published pointer, unpublish first backfills that current snapshot/revision into history before clearing the pointer.

In the current dashboard UI, the project-row context menu exposes `Rename project`, compare actions, `Download project`, `Download bundle`, `Duplicate`, and `Delete project`.

Single-clicking a project row opens that project in the editor as a preview tab, so browsing through projects does not clutter the editor tab row. Opening another not-yet-open project by single click replaces the previous clean preview tab; when the old preview is active, it is replaced in place so the project selection does not blink back to a persistent project first. Preview tabs are marked through Rivet's transient tab UI state and render italic in the editor tab row. Clicking an already-open persistent project just activates that tab and leaves the current preview tab open until another project needs the preview slot. Double-clicking the row, editing the opened project, running it, saving it, activating Remote Debugger on the active preview project, or hitting an unsafe replacement condition promotes that tab to a normal persistent editor tab. Remote Debugger promotion observes Rivet's `external-debugger` session target only, so hosted internal Node executor reconnects do not persist preview tabs. The project details card keeps the visibly button-like `Settings` action before `Save`; it does not provide a separate edit/open button and shows `Save` only when the selected workflow is the active editor project and has unsaved changes. Clicking folders or blank tree space (including either side of a project row) preserves the selected project and its details, even when its folder is collapsed. Clicking another project selects that project instead; ordinary folder navigation does not reload the editor.

- `Rename project` edits the project name inline in the tree; `Enter` closes the edit field and shows a preloader on the project name while the API saves, while `Esc` or focus leaving the edit field cancels without calling the API
- `Compare opened project with this one` loads the right-clicked project's saved `.rivet-project` as Rivet's compare reference for the currently open editor project; compare mode is transient editor state and is not written into project YAML, server settings, or published history. If the right-clicked project is in `Unpublished changes`, the dashboard asks whether to compare against its published snapshot or saved live file with unpublished changes. The wrapper labels the compare sides with the right-clicked project name, adding a version suffix when that choice was needed, and the open project name.
- `Compare to the published version` appears only on the active/open project row when that project is in `Unpublished changes`; it resolves the current published history entry, loads that stored snapshot as the compare reference, labels the compare sides `Published` and `Unpublished`, and leaves the editor on the live unpublished project instead of opening a preview tab

The shared editor renders deleted comparison nodes from that reference snapshot, with passive body previews, reference ports and an **Inspect deleted node** action (also double-click). The inspector exposes complete saved settings, including unavailable plugin nodes and reference library definitions, without modifying either project. Replacing/exiting a comparison or switching projects invalidates inspection. Reference rendering and measurement ownership are documented in [App architecture](../APP-ARCHITECTURE.md); hosted acceptance coverage is `project-compare-mode.spec.ts`.

The folder-row context menu exposes `Rename folder`, `New folder`, `New project`, `Upload project`, and `Delete folder`.

- `Rename folder` edits the folder name inline in the tree; `Enter` closes the edit field and shows a preloader on the folder name while the API saves, while `Esc` or focus leaving the edit field cancels without calling the API
- `Delete folder` is enabled only for empty folders in the dashboard, and the API still rejects non-empty folder deletion if called directly

`Delete project` is still guarded:

- for projects with no workflow endpoint publication and no published web apps, clicking it opens Project Settings directly on `Danger zone`; the user must still click `Delete project` there and confirm to complete deletion
- for projects with a published workflow endpoint, unpublished workflow changes, or any published web apps, it opens Project Settings on `Endpoint` and shows the reminder to unpublish the workflow endpoint and web apps first
- opening Settings normally still starts on `Endpoint`, including after closing a settings modal opened by Delete. The initial tab is navigation intent only, not permission to delete; verified publication reads and the existing final confirmation remain required
- the context-menu action remains enabled for all publication states because it only navigates to settings; it must not advertise `aria-disabled` while retaining an active handler. Actual removal stays disabled in `Danger zone` until publication guards pass. Browser regressions use normal clicks and keyboard activation, never forced clicks to bypass disabled semantics

The API delete route rejects direct deletion while a workflow endpoint or web app publication still exists. After the project is fully unpublished, deletion cleans up the saved project, its attached data, recording references, and stored publication/history artifacts.

## Folder management

Workflow folders are managed through:

- `POST /api/workflows/folders`
- `PATCH /api/workflows/folders`
- `DELETE /api/workflows/folders`

Current folder behavior:

- the workflow library's `+ New folder` action creates new folders at the root level
- a folder row's `New folder` context-menu action creates a child folder by sending the selected folder's relative path as `parentRelativePath`, then expands the parent and new child
- `Rename folder` shows the shared inline edit field on the selected folder row, hides that field immediately when the user presses `Enter`, shows a preloader on the folder name while the backend rename is pending, returns `movedProjectPaths`, and lets the dashboard retarget open editor tabs without closing them
- pressing `Esc` or clicking away from the inline folder edit field cancels without calling the rename API
- a folder keeps its previous expanded or collapsed state after rename, even when the active project path inside that folder is retargeted
- folder rename preserves expanded-state intent by remapping the saved expanded-folder ids to the new relative path
- `Delete folder` is restricted to empty folders only
- the dashboard shows `Delete folder` as disabled for non-empty folders, and the API enforces the same rule with `409 Only empty folders can be deleted`
- projects and folders can be moved by drag-and-drop, which calls the move route and returns `movedProjectPaths` when project paths changed
- folder moves and renames are intentionally path-based operations; they do not create new workflow IDs or duplicate any project state

## Project creation

Projects can now also be created inside workflow folders from the folder-row context menu or through:

- `POST /api/workflows/projects`

Current creation behavior:

- folder-level project creation currently exists only in the folder-row context menu's `New project` action
- the dashboard prompts for a new project name and posts that name plus the target folder path to the API
- the server writes a new blank `.rivet-project` file in the selected folder and returns it as a normal unpublished workflow project
- after successful creation, the dashboard expands the folder, refreshes the tree, and opens the new project in the editor
- unlike upload/duplicate/download, creation is intentionally disruptive to the current editor session because opening the new project is part of the UX
- if the folder already contains that exact project name, the API returns `409` instead of auto-numbering or overwriting

## Project rename

Projects are renamed from the workflow-library project context menu or by pressing `F2` while the selected project row has focus, not from Project Settings. The project row uses the same shared inline edit field as folder rename, with the current name selected. `Esc` or click-away cancels without an API call, and `Enter` hides the field immediately while a row preloader remains until `PATCH /api/workflows/projects` resolves.

Rename changes only the workflow tree/catalog name and project path. It preserves the saved `.rivet-project` payload and, in managed storage, the current draft revision, so a published project remains published after a rename. Normal hosted project paths supply the displayed title, and the editor receives an in-memory title/path update for open tabs. A later real save aligns `project.metadata.title` with the tree name; because that changes the saved project payload, it correctly becomes unpublished changes when the project was published.

When the API returns `movedProjectPaths`, the dashboard retargets the selected project, open editor tabs, and Project Settings state to the new absolute path without opening a different project. The editor bridge waits for Rivet to acknowledge the path move before the rename/move interaction completes, so immediately reactivating an already-open moved project does not race against stale editor paths and reload from disk. If an already-open project file was renamed, the editor bridge calls `RivetWorkspaceHost.updateProjectMetadata(projectId, { title }, { path, persistedExternally: true, changeSource: 'external-wrapper-rename' })` so Rivet updates the tab title, live project metadata, inactive opened snapshot, remembered path, and clean baseline through its hosted workspace seam. Folder moves and renames where the project file name is unchanged still use the same method with an empty metadata patch plus the new `path`, because the path is the part that changed. The wrapper does not reload the active project or import Rivet dirty-state atoms just to refresh title surfaces, and unrelated unsaved graph edits stay dirty. If the API rejects the rename, the preloader clears and the tree returns to the original row name while the error toast reports the server message.

## Project duplication

Projects can now be duplicated from the workflow tree's project-row context menu or through:

- `POST /api/workflows/projects/duplicate`

Current duplication behavior:

- the duplicate is created in the same folder as the source project
- `POST /api/workflows/projects/duplicate` now accepts `{ "relativePath": string, "version"?: "live" | "published" }`
- duplicate names use the same saved-version tag model as downloads:
  - `Name [unpublished] Copy`
  - `Name [published] Copy`
  - `Name [unpublished changes] Copy`
- if that exact duplicate stem already exists in the folder, the API numbers it as `... Copy 1`, `... Copy 2`, and so on
- duplicating an already duplicated project stays literal, so `Name [unpublished] Copy` becomes `Name [unpublished] Copy [unpublished] Copy` before numbered variants are needed
- for `unpublished`, the dashboard duplicates the saved live file immediately
- for `published`, the dashboard duplicates the published snapshot immediately
- for `unpublished_changes`, the dashboard opens a chooser so the user can duplicate either the published snapshot or the saved live file with unpublished changes
- the server creates a draft revision under a new `project.metadata.id`, sets the title to the duplicate name and remaps the selected revision's datasets to the new owner
- the dashboard refreshes the tree after duplication but does not auto-select, auto-open, auto-expand folders, highlight, or otherwise change the current editor session

The new workflow starts unpublished. Its endpoint settings, web-app publications,
published version history and recording history are independent of the original.

## Project uploading

Projects can now also be uploaded into workflow folders from the folder-row context menu or through:

- `POST /api/workflows/projects/upload`

Current upload behavior:

- the custom upload action currently exists only on folder rows
- the dashboard opens a browser file picker and reads the chosen `.rivet-project` file locally before sending it to the API
- some browsers do not reliably pre-filter Rivet's custom `.rivet-project` extension in that picker, so the dashboard validates the selected filename after picking and the API validates it again
- the server parses the uploaded project, assigns a fresh `project.metadata.id`, sets the title to the final saved name and creates a draft revision in the selected folder
- name collisions are resolved as `Name`, then `Name 1`, `Name 2`, and so on
- the uploaded project starts as a normal unpublished workflow because only the project file is imported
- the dashboard refreshes the tree after upload but does not auto-select, auto-open, auto-expand folders, highlight, or otherwise change the current editor session

A single-file upload excludes datasets, publication settings and history, and recording history.

## Project downloading

The separate **Download bundle** project-row action prepares a ZIP with
recursive saved project/version snapshots, matching datasets and a portable manifest.
It does not alter the ordinary single-file behavior below. See
[Portable project bundles](project-bundles.md) for the async API, resumable downloads,
local Node execution, limits and sensitive-data considerations.

Projects can now also be downloaded from the workflow tree's project-row context menu or through:

- `POST /api/workflows/projects/download`
- `GET /api/workflows/projects/published-versions?relativePath=<project>`
- `PATCH /api/workflows/projects/published-versions/star`
- `PATCH /api/workflows/projects/published-versions/comment`
- `POST /api/workflows/projects/published-versions/download`
- `POST /api/workflows/projects/published-versions/preview`
- `POST /api/workflows/projects/published-versions/restore`

The custom context menu currently exists only on project rows. Folder rows still do not expose download actions.

Download behavior is based on saved server-side state only:

- unsaved editor changes are ignored
- only the `.rivet-project` file is downloaded
- dataset sidecars, server settings, published datasets, and recordings are not included

Current download behavior by status:

- **Unpublished**
  - downloads the saved live project file
  - filename tag: `[unpublished]`
- **Published**
  - one-click `Download project` in the dashboard downloads the published version, even if the saved live file currently matches it
  - filename tag: `[published]`
- **Unpublished changes**
  - opens a chooser in the dashboard
  - `Download published` returns the published snapshot
  - `Download unpublished changes` returns the saved live project file with the unpublished edits
  - filename tags: `[published]` and `[unpublished changes]`

The download flow is non-destructive to the current UI state:

- it does not refresh the workflow tree
- it does not change the current selection
- it does not auto-open the downloaded project in the editor
- it does not auto-expand folders

A project-only history download returns the stored `.rivet-project` snapshot. A
protected release with dependencies or datasets downloads the exact artifacts
and a revision manifest as ZIP. History preview reads each selected artifact
as JSON with its stored project and optional dataset snapshot.

Filename format is:

- `Name [unpublished].rivet-project`
- `Name [published].rivet-project`
- `Name [unpublished changes].rivet-project`

## Published endpoint revision history

This section covers endpoint publications only. Per-app captured history remains an [open question](backlog.md).

Project Settings exposes a `Published endpoint revision history` tab alongside Endpoint, Web apps, LLM profile suspension, and Danger zone. `WorkflowPublishedVersionHistoryPanel` lists publish events newest-first, marks the version that is currently serving the published endpoint as `Current`, lets the user star or unstar special versions, add a short comment label for each version, paginates the list after 10 versions, and lets the user download, preview, or restore any stored project snapshot. History is embedded in the settings tab; the obsolete standalone modal/controller state has been removed. History mutations lock tab navigation and modal dismissal until they settle. After restore, the settings publication snapshot is refreshed before the user can return to endpoint/web-app actions. Review first disarms the old publication preconditions, so a failed refresh leaves publication actions disabled until explicit fresh review succeeds.

The Danger zone tab is the only place inside Project Settings that exposes Delete project. It explains irreversible removal of the project, datasets, publication history, and recordings, and warns about dependent projects/schedules. The existing fully-unpublished guard and final confirmation remain required; the other tabs do not render a delete footer. Settings tabs stay vertical and stack above the panel on narrow screens. Descriptive/help text across project settings, app settings, scheduled runs, recordings, statistics, published items, and history shares the 14px/1.5 tokens in `modal-sizing.css`.

PostgreSQL stores stars and comments on `workflow_published_versions`.

- rows without a comment show a secondary `Comment` button; rows with a comment show the saved label as text that switches into an editor when clicked
- the dashboard updates stars optimistically and saves comments on blur/Enter, cancels draft edits on Escape, then replaces the row with the API response, so the API remains the durable source of truth

**Preview** switches the project tree into History preview and opens the root
revision in a detached, read-only editor tab. Each captured project tab uses
the title `<Name> (history preview)`. History preview uses the ordinary folder,
bundle and project rows with the captured paths. It shows separate
rows when the release uses two revisions of the same project. Publication
checks the captured paths and bundle membership under the topology lock before
committing. The dashboard requests the authorized history projection first
and loads each artifact on demand. Choosing a live project cancels a pending
history tree request. Starting bundle comparison exits History preview and
cancels its pending work. Within History preview, a newer frozen project
selection supersedes the earlier artifact load. The editor acknowledges
cancellation so the dashboard can resume following tab selection immediately.
Historical Subgraph names, ports and navigation use the exact captured
call-site binding. A legacy entry with only the root reports missing
dependency history. Its uncaptured Subgraphs show a compact unavailable label and retain
their saved ports. The sidebar’s **Exit history preview** closes the preview
tabs and preserves ordinary editor tabs and unsaved drafts.

**Restore** activates the selected revision at the current endpoint address
and records a new history entry. It preserves the saved project, dataset,
draft endpoint name, web-app bindings and unsaved editor tabs. If there is no
live address, it uses the currently configured address after the same
ownership check. The restore command checks the project ID and publication
version. The confirmation shows the address from the same reviewed server
snapshot used for that command. A concurrent draft save does not invalidate
that review. Restore repoints the root revision and its release in one
transaction. Store and editor invalidation stay scoped to executable
publication state.

Publication settings verify the saved project ID as well as its path.
History pairs the confirmed restore address with the reviewed publication
version. When a mutation response is lost or incomplete, the browser refreshes
the project tree and requires a fresh review before accepting another write.

In `published-revision-history.spec.ts`, restore completion must be observed
through the newly created version's enabled control before navigating away.
Counting the request or checking the endpoint/Current text is insufficient: both
texts can already match the old row while restoration and fresh review still
own the navigation lock. Keep the enabled-control wait tied to the restored
version ID rather than adding a sleep or increasing the timeout.

### Frozen endpoint releases

Managed schema 22 stores releases and pins their project and dataset
artifacts. Every managed endpoint Publish or Update captures the saved root
and effective dependency revisions. Existing legacy publications keep their
previous dependency resolution until explicitly updated. Current requests on
the public and internal routes use the exact release
pointer, reuse its prepared artifacts and build run-local reference providers.
A cold load uses the same pinned root and dependencies as Restore and Download.
The root pin must agree with the saved revision’s object keys, and every
dependency selector must identify one captured revision. Invalid or missing
artifacts stop execution before the graph starts. Capture and cold loads
require present dataset artifacts to decode to a dataset array. Standalone
Restore also checks dataset readability before changing the live pointer.
Editor and Latest requests keep their usual resolution.

Publish reviews the root and dependencies against the saved revisions and
bundle scope. Capture follows effective prefab and Data Bus wiring, fixed
graph calls, configured tool handlers and Run Thread callbacks. For graph
targets selected at runtime, it visits each possible local target once per
captured project revision. The server revalidates saved selections in a short
transaction. The browser checks that a release review includes the selected
draft and the source of each captured revision. The dashboard records dirty
project reports as they arrive from the active editor. When review completes,
Publish reads that snapshot directly and asks the developer to save any edited
project whose draft would be published.
**Update** can protect an existing legacy endpoint even when its draft is
unchanged. A conflicting save or move requires another review. The first
protected update attempts to capture the currently live legacy endpoint for
rollback. A missing or mismatched active history row or a confirmed invalid
legacy dataset requires explicit acknowledgement before the update. Attaching
the rollback capture requires the matching history row and revision in the
publish transaction. Storage read failures stop publication.
Managed history reads require the stored revision to belong to the project
that owns the history. Historic snapshots without a capture can still be
previewed and downloaded. Restore requires an
exact dependency set or a verified standalone root. To reuse an older root that
has no exact dependency history, open its downloaded project as an editable
draft and explicitly publish it with the reviewed saved dependencies. The
new release has its own history entry. Downloads with captured
dependencies include a ZIP manifest and all captured project and dataset
artifacts. A standalone project without a dataset keeps the project download.

The [release reader](../../packages/studio-server-api/src/routes/workflows/managed/endpoint-release-reader.ts)
and the reference overview share
[manifest validation and binding rules](../../packages/studio-server-api/src/routes/workflows/managed/endpoint-release-manifest.ts).
The overview validates the owning project, root revision and bindings using
bounded metadata reads. A missing active history row, a mismatched history
revision, or a malformed release reports project-only coverage. Only a
matching uncaptured entry or a legacy revision with no active history ID
is eligible for legacy capture. Cold execution, Restore and full revision
archives verify pins and artifact content. Preview checks the selected
artifact's saved project identity before returning its bytes.

Endpoint and published web-app badges and hollow reference indicators use one
[dashboard projection](../../packages/studio-server-web/dashboard/workflowProjectPublicationStatus.ts)
of the saved project and dependency revisions. A dependency that matches the revision used by a published
endpoint keeps its hollow green circle when the endpoint project's draft changes.
This status is **Contributes to published**. A mismatched dependency gets a
hollow yellow circle, **Contributes to unpublished changes**. These labels are
shared by marker tooltips/accessibility text, the project context-menu strip and
the existing status row in Project Settings. A contributing project without its
own endpoint shows the contribution pill in place of **Unpublished**; the endpoint
note and Publish controls still reflect its unpublished endpoint. When a project
also has its own endpoint publication, both statuses remain visible. Contribution
statuses do not change publication eligibility or access checks. In the context
menu, contribution-only summaries use an outlined strip and body. Projects with
their own publication combine both statuses in the header, with the publication
first: **Published and contributes to published**, or **Unpublished changes here
and in 3 referenced projects and contributes to unpublished changes**, for example.
The publication status controls the header and body colors even when the
contribution status differs. Wrapped headers retain the full **Settings** click
target and accessible status description; the referenced-project count remains
an independent link to **Changes in referenced projects**. The project name uses
the same color as its hollow circle. The editor tracks unsaved work for
the Save controls and the publish review guard. Saving a selected dependency
refreshes the reference overview even when the caller's saved revision stays
the same. The project summary refreshes web-app links from the owning project's
saved settings and revision, including revision-only changes that keep the same
timestamp and publication version. Returned links must match the requested path,
catalog identity and known immutable project identity; a replacement at the same
path is shown as unavailable until the current project is loaded. Superseded
reads cannot restore an older link. A change to the derived endpoint status reuses the
existing web-app result. The **Changes in referenced projects** modal lists the
changed dependencies without changing release comparisons or access rules. The
tree shows external reference counts closely beneath each bundle title, aligned
with the title text after the bundle icon. The name and reference link share one
hover highlight; the arrow and project count stay aligned with the name line.
The reference link remains a separate button and does not expand the bundle.
Background refreshes from opening or closing tabs keep the
last reference indicators visible until the current request finishes. Only
the latest tree generation's response can replace them.

Every project context-menu summary can show **Contributes to N projects** and
**References N projects**, in that order below its name and any API/APP lines.
Each link is hidden when its count is zero, regardless of the project's status.
They look like ordinary text, with an underline on hover or keyboard focus.
A divider sits above every nonempty relationship block, including projects
without API/APP rows. Both links open **`<project name>`: project relationships**
with the matching **Contributes to N / References N** option selected. The
switcher changes the list in the same modal without fetching again. Zero-count
options remain selectable. Missing reference data appears as unavailable.
Refreshing reference data or the project name keeps the selected
view. The title uses the current project name and wraps long headings.

Both views resolve project IDs against the current tree, then group by
`bundleId`. A stale or missing path in the reference overview can predate
a move or restore. Use the live project for its name, path and open action.
The current project's bundle appears first when it has matches. Other bundles
and the projects within each group are sorted alphabetically. Headings use the
bundle folder name, or its full relative path when displayed names collide.
**Unbundled projects** and **Unavailable projects** appear last when present.
The switcher counts distinct projects. Grouping reuses the loaded tree and
updates when it refreshes.

The **Contributes to N** view lists published projects that depend on it, directly or through other
referenced projects. Each project appears once, even when both its
endpoint and several web apps use the dependency. The list uses current project
names and paths without the project-file extension, and offers **Open project**.
Both relationship views show each available project's current colored status
below its name, using the same publication/contribution projection and badge
colors as the project tree and settings. This includes published web apps,
changed referenced projects and combined publication/contribution labels.
Plain unpublished projects and unavailable projects have no status badge.
Long labels wrap within the card; status display makes no additional requests.

This reverse lookup comes from the same accepted publication overview as the
contribution indicators. It includes published web apps independently of the
owning project's endpoint, excludes removed/unpublished publications, and makes
no extra request when the dialog opens. Partial coverage is disclosed when it
could add a missing consumer; known consumers remain visible.
Missing overview entries for an active endpoint or web app also count as partial
coverage, including when an older API omits the web-app overview entirely.
The API reports `publicationsComplete` separately from dependency coverage. When
every active publication is present, an incompletely indexed caller already
confirmed to use the selected project cannot add another distinct project to
that reverse list. Other unverified callers, truncated publication inventories
and older incomplete responses still produce the warning. This distinction does
not relax the caller's own dependency or release-verification warning.

The **References N** view lists distinct direct references in Saved latest,
including unpublished work and projects in the same bundle.
Indirect dependencies and a publication's older captured references do not add
to this count. It reuses the project list/open action and omits the file extension
from displayed paths. The reference overview carries bounded advisory metadata
from current revision indexes, without reading project bodies or changing the
endpoint execution path. The UI accepts saved-reference data only when the
project identity and draft revision still match the current tree. Publication
status, contribution semantics and access checks remain authoritative as before.
The metadata read is capped at 1,000 source projects and 12 MiB of summaries
within the overview's existing read-only transaction and statement deadline.
Missing or incomplete summaries never become an asserted zero-reference result.
The focused `check:project-publication` command includes the relationships modal
and summary components, using the same SVG component types as the Vite build.

For example, a saved project containing a missing library-node definition has
incomplete project-wide reference metadata. If that project is already a
confirmed consumer of the selected dependency, its missing metadata cannot
increase the count of distinct consumers. The overview does not invent or
restore library definitions and does not mark that saved project fully verified.

Continuous protection of live
Saved latest dependencies is deferred; the contribution list does not claim it.

Legacy endpoints without a captured release are included by following their
published root's live reference selectors, just as execution does. Their
`referenceCoverage` describes dependency discovery separately from `coverage`,
which still describes frozen-release capture. Complete live discovery can show
all contributing projects without implying that a release has been captured.
The existing capture warning and explicit update action remain in place; reading
the overview never republishes a project or creates a release. Missing reference
metadata remains unverified. Invalid captured manifests or history bindings do
not fall back to live discovery.

Published web apps also contribute to the reference overview, even when their
project has no published endpoint. The reader starts from each app's active
published root revision and follows nested references using the same live
Saved latest, Published, and declared-project-reference selection rules as
execution. Saving a dependency selected as Saved latest changes the live app
immediately and keeps a valid contribution green; it does not require an app
republish. Missing selected revisions or forbidden bundle references are yellow
and appear in reference diagnostics. Endpoint capture comparisons still take
priority when the same dependency also differs from a frozen endpoint release.
App-specific dependency failures affect that app and the aggregate project status,
while an independent endpoint and sibling apps retain their own statuses.
The Settings Endpoint tab uses the endpoint-only dependency summary, including
its warning and reference-link scope; the project context menu remains aggregate.
That scope also applies to the link's availability and the dialog it opens: an
app failure cannot make a healthy endpoint's **Published** label clickable or
add app-only failures to the endpoint's reference details.
Multiple publications referencing the same changed project count it once in
the project's reference dialog. Unpublished apps and archived revisions do not
contribute, and incomplete metadata never establishes a green contribution.
Failed or incomplete overview reads also mark app-only publications as
**Dependencies unverified**. If one publication has a confirmed saved-revision
change while another has an unavailable selection of the same project, the
merged diagnostics preserve both facts and still count the changed project once.
This also applies when one endpoint selects the same project through different
version selectors: a known saved-revision difference is retained even when
another selection is unavailable. An unavailable or unchanged selection alone
does not count as a confirmed edit. When partial coverage leaves some known
results, reference details display those results with an explicit incomplete
verification notice; displaying results does not imply full coverage.

The live publication overview reads reachable revision summaries and current
selection pointers in the existing read-only snapshot, without loading project
artifacts or executing graphs. It retains the five-second SQL timeout and bounds
published apps and legacy endpoint roots, reachable revisions, metadata bytes,
returned dependencies, and traversal work. This dashboard read adds no work to
workflow execution or endpoint lookup.
The SQL node budget applies before sorting and metadata aggregation, so a large
reachable graph cannot force a complete traversal merely to return a bounded
response. Selector metadata must contain an exact supported string; malformed
values make coverage unverified rather than establishing a green marker.
Forbidden Subgraph branches are reported at their boundary and are not traversed;
declared project references retain their existing cross-bundle selection rules.

Regression coverage lives in the managed `test:references-managed` suite,
`tests/published-items.test.ts`, `playwright-observe/published-revision-history.spec.ts`
and the relationship and publication cases in `playwright-observe/workflow-library-layout.spec.ts`.
Check the status strip for each publication state. Exercise the relationships
dialog by direction and availability, including empty lists. Keep it open
across project saves to check that the selected direction survives an incomplete
overview and the next refresh picks up renamed bundles.
The PostgreSQL suites verify active app and uncaptured endpoint roots, live
selectors, cycles, invalid metadata and forbidden branches without reading
project blobs. The 5,000-project fixture checks the actual recursive SQL plan
against the 4,001-node sentinel budget, and a separate fixture checks publication
inventory truncation. Unit and browser checks cover green/yellow contributions,
independent endpoint and app statuses, mixed changed/unavailable selections,
target-specific completeness, unknown callers, partial coverage, failed reads
and unpublishing. These checks establish local correctness; hosted
latency and production behavior require separate release evidence.

The context-menu Settings strip distinguishes saved local changes from changes
in distinct referenced projects. It says **Unpublished changes** for local-only
changes, **Unpublished changes in N referenced projects** for reference-only
changes, and **Unpublished changes here and in N referenced projects** for both.
Counts are by project, not call site, with singular wording for one project.
Missing dependencies do not count as confirmed edits; unavailable/unverified
states remain explicit. The strip body and cog open Project Settings; the
underlined count is a separate keyboard-accessible button that opens
**Changes in referenced projects** directly and closes the context menu. Project
Settings shows the same full status wording and reference link instead of a
chain-link icon. Closing reference details there preserves pending form drafts.
The Endpoint tab retains its endpoint-only status and publication action rules.
Unavailable dependency statuses also retain a link to their diagnostics. API/APP
rows display the live route path and retain the existing copy/open behavior;
a different route host is never hidden.
The **External references** modal groups targets beneath the calling bundle
project and each Subgraph's graph and node path. Each target shows its name,
path and **Open project** action in order. The source heading's tooltip shows
the bundle member path and saved revision time. **Open project** uses catalog
identity and the normal persistent editor tab action.

The `published-revision-history.spec.ts` browser check measures the target path
and action together in one browser frame. Separate bounding-box reads can span
the opening dialog's animation and report an overlap even when both elements
move together. The check retains the no-overlap assertion and normal timeouts.

A missing saved revision keeps the member in its bundle and marks coverage
incomplete. A published project whose dependency check is unavailable displays
**Dependencies unverified**. When Update can capture a legacy endpoint, the
status instead prompts the developer to update it. The changed-projects dialog
groups current bundle members under **In the same bundle** and lists other targets
under **External references**. It shows the active revision and saved selection
for each selector and updates when the saved status changes. Backfill can
rebuild current-format summaries with a damaged identity or missing or
malformed call fields. Known extraction gaps remain visible. A completed
backfill sends one catalog refresh hint and leaves execution caches warm.

Migration 22 introduced release bindings. Readers predating the binding
can silently serve the wrong dependency selection. Check
[schema compatibility](release.md#schema-compatibility) and verify a recent
metadata and object backup before changing readers.

The object reference verifier includes captured
artifacts during reconciliation and deletion, even after a dependency project
or its saved revision has been deleted. Recover metadata and objects together
from the same checkpoint.

The history is keyed by the stable workflow/project ID, not the display name, so renaming or moving a project keeps its history attached. Duplicating and uploading intentionally create fresh workflow IDs, so they start with empty history.

For projects that were already published before the history feature existed, the API exposes the current published snapshot/revision as a single legacy history entry when the stored published pointer still exists. If the user publishes again, the API first backfills that legacy entry where possible, then writes the new version entry, so the previous current publish is not lost from history. New publish events use explicit history metadata/version rows.

Unpublishing clears the current published pointer but keeps history rows/snapshots. Deleting a project removes the project's history along with the live project, datasets and recording history.

### Bundle project connections

**Bundle actions → Project connections** opens a clustered map of Saved latest
references. It includes every bundle member, including isolated projects, and
external projects reached by following the members' outgoing dependencies
recursively. Incoming consumers of a member or shared dependency do not appear
unless the bundle also depends on them. Arrows point from the
referencing project to the referenced project. These are declared saved
references, not a trace of a particular execution or a frozen publication.
Every arrow is a direct reference: `A → B → C` does not add `A → C`. If A also
declares C directly, that arrow remains even though an indirect path also exists.
Following connections selects the visible projects without inventing extra arrows.

Separate labeled outlines identify **Bundle projects** and **External projects**;
each project appears once. Cards show the name and aggregate publication status
(endpoint and web apps). External cards also show the full extension-free path,
wrapped beneath the name. Cards grow to fit it and the layout routes around their
actual dimensions. Short names use narrower cards instead of a fixed width;
external paths retain a readable minimum width. Bundle-member cards omit the path. No project card has a hover
tooltip; hovering still highlights connections. Clicking a card opens the project
through the normal editor flow. Missing projects retain a known reference path
when available, while their Open action remains disabled.
Hovering or focusing a card highlights its direct connections. The modal contains
the standard titled modal header/backdrop and a natively scrolling map, without a
search toolbar, zoom controls or a detail panel. Arrowheads use fixed SVG user-space
dimensions, so increasing the highlighted line width does not enlarge its arrowhead.

[ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html),
via the EPL-2.0-licensed `elkjs`, places projects in a top-to-bottom dependency
flow. Its compound-graph layout keeps membership groups together, reorders nodes
to reduce crossings and routes orthogonal edges around cards; feedback edges retain
their direction through cycles. Reference counts alone do not determine positions.
This reduces clutter but does not promise a crossing-free drawing for every graph.
Layout runs in a browser worker, terminated on close or replacement. Late results
cannot overwrite a newer graph. Input order and the layout seed are deterministic.
Network-simplex node placement and a crossing-search thoroughness of 50 apply to
both the root and each cluster. Movable attachment positions reduce small offset
bends. A bounded cleanup removes unnecessary local return detours only when it
preserves ports and direction, clears cards and titles, and adds no crossings,
wire overlaps or ambiguous junctions. See the [layout study](bundle-project-connections-layout.md)
for measured results and rejected alternatives; the view performs one layout run,
not a candidate search on every open.

The map never silently treats missing metadata as no references. Missing target
projects remain visible with a disabled Open button. Warnings distinguish
unverified projects in the selected bundle and unverified external dependencies.
An incomplete incoming consumer elsewhere in the library produces no warning
and does not trigger inspection for this diagram. Relevant missing metadata
retains automatic inspection and its status. Project connections omits
**Reference details** and **Check again**;
the Project relationships modal still offers those controls.
Layout failures, including worker load errors, offer an explicit
retry. Drawing the map reuses the accepted reference overview; optional recovery
owns the separate bounded artifact reads described below. Endpoint execution
does no recovery work. Closing returns focus to the bundle;
opening a project leaves focus to the normal editor flow.

When an affected map or relationship view opens, automatic reference recovery can
inspect exact saved artifacts on the separate control service when explicitly
enabled with `RIVET_REFERENCE_RECOVERY_ENABLED=1`. Supported Compose commands
forward that setting (including a tier-specific override) only to control.
The production Helm overlay selects `referenceRecovery.enabled=true` for the
next qualified rollout; the base chart remains off and maintenance validation
disables it. Endpoint-latency, concurrent control-memory and staging qualification
remain required before production activation. Known direct
connections remain visible during the check. In Project relationships, unresolved
projects, graphs and nodes appear in expandable **Reference details**, with the
existing **Open project** action.
Missing library definitions cannot be recreated from a file that no longer contains them.
Published diagnostics identify the inspected revision; Open project opens current Saved latest.
The worker has five seconds total to start and initialize, five seconds per
artifact read and two seconds per inspection. Recovery checks each reply against
its deadline even when the request thread was busy. A timeout identifies the
project with `work-limit` and leaves it eligible for the next admitted pass.
Cached storage failures retain their original expiry, so repeated checks cannot
keep a resolved failure hidden.
Failed rechecks preserve already verified direct connections for the same current
revision while showing the new diagnostic. They neither extend the retained
observations' lifetime nor carry them across changed revisions/publications.

Ordinary overview reads remain metadata-only. Recovery uses one request-owned
database session and parser worker, a 20-second work deadline, 20 revisions and
32 MiB each of stored/decoded attempted bytes per pass. Recovery disables PostgreSQL
JIT on its dedicated session. Even a small publication chain can trigger compilation
of the recursive query on every round and exhaust the 500 ms statement timeout
under load. A 60-second process start limit and installation advisory lock
prevent overlapping passes. Closing or switching views, revoking access and
shutting down the backend cancel owned work. Combined/execution/evaluation
profiles do not inspect artifacts; an older API has no implicit browser-side fallback.

The dedicated client enforces a 100 ms lock timeout, 500 ms connection and
statement limits and a 750 ms query deadline even when the database URL carries
different settings. These limits apply only to recovery. PostgreSQL can still
be flushing its write-ahead log when the client stops waiting. Each successful
repair records a unique receipt in the same session and transaction as the
update. After a client read timeout, recovery checks the receipt once on the
same connection. The query and pass deadlines still apply. Only a matching
receipt confirms the repair. An unconfirmed write makes the pass unavailable.
Recovery never replays the update or attributes another writer's changes to
this pass.

Partial map facts remain separate from strict publication/deletion checks and
contribution status. Only canonical extraction can repair the strict index, with
exact revision/blob/old-JSONB and active-pointer checks. No save-time extraction,
schema change, endpoint cache eviction or execution-worker work was added.

`tests/bundle-project-connections.test.ts` covers outgoing dependency membership,
excluded incoming consumers, duplicate references, cycles, missing targets,
separate groups and edge/card geometry with
the real layout engine. The required editor browser selection includes
`bundle-project-connections.spec.ts` for a densely connected graph, worker-load recovery,
keyboard highlighting, focus return, narrow-screen scrolling and
opening projects through the existing editor action. It also checks the standard
modal theme/backdrop and unchanged arrowhead dimensions during highlighting.

## Endpoint resolution

| Default path | Selection |
| --- | --- |
| `POST /workflows/:endpointName` | Active published endpoint and its frozen release |
| `POST /workflows-latest/:endpointName` | Current draft endpoint name while the workflow has active published lineage |
| `/apps/:slug` | UI graph on the web app's pinned revision |
| `/apps-latest/:slug` | Matching UI graph on the latest saved draft for that published slug |

Names match case-insensitively. Unpublishing a workflow closes both workflow
routes. Each web app stays live until separately unpublished. Read configured
prefixes from `/api/config`. The [routing guide](access-and-routing.md#workflow-execution-contract)
owns route exposure, access levels, internal calls and release probes.

Both `/recordings/workflows` and its compatibility alias expose
`Server-Timing: recording_catalog;dur=...` for backend selector work, and
`x-duration-ms` for total route response-header preparation. These timings include
backend initialization when needed, but exclude earlier auth/proxy/network wait.

## HTTP execution contract

The built-in [Graph Call Path](../../packages/docs/docs/node-reference/graph-call-path.mdx) Debug node is available to published, internal-published, and latest workflow runs. It returns the current graph name and a `string[]` path from the executed entry graph through real graph calls, useful for validation alerts and Loki logs. Internal same-graph async or streaming processors do not add a false graph hop. Names are readable labels rather than stable identifiers; the node does not expose request credentials or change endpoint responses unless its outputs are explicitly connected to Graph Output nodes.

Current request/response behavior for all execution routes:

- when the HTTP request has a real body, indicated by a positive
  `Content-Length` or transfer encoding, the parsed JSON body becomes the
  workflow `input`
- when the HTTP request has no body, including a zero-length JSON request, the
  wrapper does not pass `input` to Rivet; Graph Input node defaults can apply
  normally
- an explicit JSON body of `{}` is still a real input value and overrides Graph
  Input defaults with an empty object
- published, internal published, and latest execution routes expose the incoming request headers as `context.headers`
  - header names follow Node/Express lowercase normalization
  - `context.headers` is always a plain JSON object with string values
  - duplicate or multi-value headers are joined with `, `
  - invalid header names, unsafe prototype keys, undefined values, and non-string internal values are omitted
- if the final `output` port is typed as `any`, the response body is that raw output value
- otherwise the response body is the full outputs object
- every response sets `x-duration-ms`
- With `RIVET_WORKFLOW_EXECUTION_DEBUG_HEADERS=true`, responses include
  `x-workflow-resolve-ms` for pointer resolution, `x-workflow-materialize-ms`
  for revision loading, `x-workflow-execute-ms` and `x-workflow-cache`
  (`hit` or `miss`).

- when both `RIVET_WORKFLOW_EXECUTION_DEBUG_HEADERS=true` and
  `RIVET_CODE_RUNNER_TELEMETRY=true`, execution responses also emit additive
  ManagedCodeRunner headers:
  - `x-code-runner-calls`
  - `x-code-runner-require-calls`
  - `x-code-runner-prepare-calls`
  - `x-code-runner-compile-calls`
  - `x-code-runner-prepare-ms`
  - `x-code-runner-compile-ms`
  - `x-code-runner-execute-ms`
  - `x-code-runner-cache-hits`
  - `x-code-runner-cache-misses`
  - `x-code-runner-cache`
  - `x-code-runner-force-prepare`
- successful object responses get `durationMs` injected unless already present
- failures return JSON with `error.name`/`error.message` plus `durationMs`

### Durable LLM profile suspension

Studio Server injects the [profile health store](../LLM-PROFILE-CIRCUIT-BREAKER.md)
when a saved LLM Profile enables suspension. Standalone execution leaves
this policy inactive. Control and execution share PostgreSQL state.
Hosted Evaluation trials consult it on control.

- published and latest workflow endpoints receive the store through their processor options
- HTTP compatibility and resumable WebSocket web-app actions receive the same store; reconnecting a web-app action does not create a browser-local health island

The state records only safe profile identity metadata, bounded failure timestamps, suspension state, and permit/lease data. The backend owns time and serializes same-key transitions. A suspended profile is skipped until its suspension ends; after that, one leased recovery attempt is allowed. Candidate activity renews the owning permit without shortening an existing lease. A successful recovery attempt invalidates all permits admitted before the profile was suspended. Stale permits, including a request that finishes after an administrator clears the project history, cannot mutate or recreate the record, and an existing key cannot be rebound to another project. Internally, this uses standard circuit-breaker states and leases; those implementation names are intentionally not shown in the product UI.

`GET /api/workflows/llm-profile-health?projectId=<id>` is the runtime health snapshot surface. `GET /api/workflows/llm-profile-health/admin?projectId=<id>` is the trusted hosted-editor administration surface: it adds only safe, active-suspension evidence metadata. `POST /api/workflows/llm-profile-health/reset` resets state. All require an exact project id. Reset accepts that project id alone for one atomic project-wide reset, or the project id plus one exact key; unscoped listing and key-only reset are rejected. Runtime `begin`, `finish`, and `renew` identities also require their project id. These routes use the normal wrapper proxy-auth contract and are not public workflow endpoints.

Published endpoints and web-app actions receive one API-created opaque correlation id. If their normal Run recording persists, the queue resolves pending profile-failure evidence to that existing `recordingId` before retention can consider the new bundle; it does not create a second recording or copy a prompt/provider response into health state. The correlation id can appear in authenticated recording metadata and on child cards for debugging; it is not a credential or an authorization boundary.

A hosted editor run is different. When the user enables **Record local graph executions**, the hosted provider confirms support for `GET /api/workflows/local-editor-recordings/capability` and creates a one-run opaque correlation id shared by the parent, cross-project Subgraph runs, and any LLM health evidence. This applies to both Browser-mode execution and Node-mode execution on Studio Server's internal executor. Browser mode gives the id directly to the local processor. Node mode adds it to the private remote-run protocol, starts an exact-request WebSocket recorder before the run is sent, and the Studio Server executor forwards the validated id into its processor options. After each captured live run completes, the browser sends the recorder, execution project snapshot, and optional dataset snapshot to the authenticated `POST /api/workflows/local-editor-recordings` route. This includes successful runs with no LLM nodes; an unhealthy health update is not required. A socket that disconnects before a terminal frame, or a local snapshot/upload that cannot be retained, explicitly resolves any pending health evidence as unavailable instead of leaving it pending.

The API resolves the saved hosted project through the authoritative tree by stable metadata ID, with an exact relative tree-path fallback for an older or temporarily unindexed client, and never reads a raw requested filesystem path. It then requires both project IDs to match before writing the normal replay bundle with `runKind: editor`; these editor rows are excluded from endpoint and web-app Run statistics. The upload is capped at 24 MiB of UTF-8 snapshot data, uses normal recording retention, and respects server recording policy. It is browser-to-the-same-authenticated-Studio-Server storage, not a public workflow endpoint or a cloud sync feature. The API resolves matching health evidence to that recording ID only after durable persistence. Disabled recording policy, an oversized/invalid upload, a persistence failure, a queue rejection, an unrecordable socket, or explicit recording deletion is shown as an unavailable explanation rather than a broken replay link. A mixed-version dashboard checks the capability route before it gives either hosted editor mode a correlation id, so an older server cleanly falls back to `not recorded` instead of leaving evidence pending. Desktop and external-debugger Node executors never upload editor replays through this route.

Classifier failure recordings retain enabled request/response bodies alongside
the terminal node error through the existing failure-output contract. Attempt
metadata stays separate, bounded and credential-redacted; it does not contain
these bodies. Caller cancellation records an interrupted request, not an outage,
and cannot increment suspension failures or start another fallback request.
The recording replay browser tests cover both failure bodies and interrupted
classifier attempts in Run Activity. See [classifier ownership and limits](../CLASSIFIER-NODES.md).

The wrapper-owned Project Settings > LLM profile suspension tab shows profiles that
are currently suspended, awaiting their recovery attempt, or running that attempt.
For an active suspension it also shows all contributing failed runs, labels the run
that crossed the failure threshold, and opens every available item in the existing
Run recording replay flow. Those recordings are temporarily exempt from normal age,
per-endpoint, and size retention until that suspension recovers or the health history
is cleared. An explicit administrator deletion still wins; Rivet best-effort marks the
link unavailable without turning an already-successful recording delete into a false API failure. This keeps retained recovery state visible after a suspension expires instead of
presenting the project as having no operational reliability state. Clearing history
deletes the complete stored record, including failures, suspension, and recovery attempts; it does not alter the
LLM profile suspension settings in the project. Its full-width reliability explanation
is followed by Refresh and Clear-all actions, then a divider and the current
suspension state. Project deletion performs the same project-wide cleanup
inside the workflow deletion transaction.

## Managed hot path

In `managed` mode, shared services remain authoritative, but steady-state endpoint execution is intentionally local on each API replica that serves workflow execution:

- the endpoint-pointer cache stores `runKind + normalizedEndpointName -> workflow id + relative path + revision id`
- public endpoint requests bypass that cache. The single-name published lookup uses a named PostgreSQL statement to reuse the query plan. Each call still reads current ownership, access and publication state. Batched and draft lookups use distinct unnamed SQL. If a connection proxy loses or conflicts with the prepared statement, the repository retries that read unnamed and keeps using unnamed lookups for its lifetime.
- `workflow_endpoints` stores ownership only for active published/latest public identities, not for fully unpublished saved draft endpoint names
- endpoint sync prunes stale `workflow_endpoints` rows whose lookup no longer matches the owning workflow's active latest or published endpoint identity
- the revision-materialization cache stores immutable raw project and dataset contents by `revisionId`
- the API rebuilds a fresh per-request `Project`, attached data, and `NodeDatasetProvider` from cached raw contents so request isolation is preserved
- publish, save, unpublish, rename, move, and delete operations invalidate the affected endpoint-pointer entries immediately
- a managed save invalidates execution cache whenever the workflow has either a published workflow endpoint or at least one `workflow_web_apps` row, because `/apps-latest/<slug>` reads the current draft revision even when the project is not published as a workflow endpoint
- if the invalidation listener is unhealthy, the API clears and bypasses the pointer cache until listener health is restored; correctness wins over latency in degraded mode

That means a managed endpoint can have a slower first hit after pod start or after an invalidating workflow mutation, while repeated hits for the same trivial workflow settle onto the warm local path.

That cache/invalidation model is reused unchanged across both API planes:

- execution-plane API replicas serve the published route
- control-plane API replicas still serve the latest route
- both planes stay correct through the same managed invalidation and immutable-revision cache rules

In local Docker combined mode, those same route families still terminate at the single `api` container because the local stacks do not split the API profile by default.

The later cleanup pass did not change those cache semantics. It was structural only:

- execution invalidation and execution loading were extracted out of the large managed backend file into focused internal modules
- behavioral race/degradation tests replaced brittle source-regex assertions
- same-process post-commit invalidation remains authoritative for the writer replica, and the later hardening pass makes that replica ignore its own `NOTIFY` payload when Postgres reflects the same committed change back
- listener lifecycle is hardened so backend initialization waits for the invalidation listener, failed initialization can be retried cleanly, and disposal cannot accidentally let a late listener startup become healthy afterward
- no public execution route contract changed
- negative caching and publish-time prewarm are still intentionally absent in the first version

## Internal wiring

See [workflow repositories and serving composition](./architecture.md#workflow-repositories-and-serving-composition)
for the owners of each operation. The API uses the following boundaries when publishing or executing a project.

- `publication-storage.ts` dispatches reviewed commands. `managed/publication.ts` owns activation and history.
- `project-references.ts` bounds incoming reference checks. `managed/references.ts` owns access to the index and the recovery worker.
- `execution-storage.ts` handles public lookup admission, web-app binding identity and hosted loaders. `managed/execution-service.ts` resolves execution sources.
- `managed-virtual-io.ts` defines hosted virtual-file behavior. `recording-storage.ts` applies recording retention policy across execution surfaces.
- `managed/backend.ts` composes the repositories over one `managed/context.ts` and coordinates their lifetime.

## Endpoint processor API

Endpoint execution intentionally uses Rivet Node's `createProcessor(...)` rather than `runGraph(...)`. `runGraph(...)` can accept most of the same runtime inputs the wrapper passes today, including request `inputs`, request-header `context`, `ManagedCodeRunner`, dataset providers, project-reference loading, project path, and the latest remote debugger. The reason the wrapper keeps `createProcessor(...)` is that it exposes the underlying `GraphProcessor` before the run starts.

That exposed processor is part of the current recording/replay contract:

- `ExecutionRecorder.record(processor.processor)` must attach before `processor.run()` so endpoint runs produce replay-compatible `recording.rivet-recording.gz` payloads.
- the endpoint can still choose explicit processor runtime behavior if upstream changes `runGraph(...)` defaults, because `createProcessor(...)` accepts `runtimeProfile` while `runGraph(...)` chooses its own default run plan.

Do not replace this path with `runGraph(...)` unless upstream exposes an equivalent pre-run processor/recording hook or the wrapper recording format is deliberately redesigned.

## Workflow execution auth

See [workflow execution auth](access-and-routing.md#workflow-execution-auth)
for the bearer token, verified clients, internal network boundary and editor
credentials. A web-app visitor session does not authorize a workflow call.

## Execution recordings

Successful and failed runs of published, latest and internal endpoints and
published or latest web-app actions are eligible for capture. A successful
run whose final `output` is `control-flow-excluded` is marked `suspicious`.

Attach the recorder before `processor.run()`. The foreground response determines
`x-workflow-execute-ms`. Recording duration ends at processor settlement, which
can include asynchronous work after the response. Neither duration includes
queued serialization, compression or storage writes. See
[async completion](#endpoint-responses-and-async-completion) for permit release.

Capture is best effort. If [queue or handoff limits](#recording-defaults-and-retention)
prevent admission, Rivet reports the rejected recording and continues serving
requests. See [recording durability](recording-durability.md) for recovery and
[runtime libraries](runtime-libraries.md#resolution-behavior) for Code node
dependency resolution.

The PostgreSQL `workflow_recordings` row holds timestamps, endpoint, run kind,
verdict, duration, encoding and byte counts. Its blob keys reference immutable
objects in S3-compatible storage.

- `recording_blob_key` references the serialized `ExecutionRecorder` output.
- `replay_project_blob_key` references a snapshot of the executed project state.
- `replay_dataset_blob_key` references the optional dataset snapshot.

Bundles are keyed by the source workflow metadata ID, so recordings stay attached across project renames, moves, and endpoint-name changes. Project deletion removes that recording history as part of workflow cleanup.

## Recording defaults and retention

The dashboard manages recording history limits in `Settings` → `Run recordings`. The API stores these values in a revisioned PostgreSQL App Settings row.

| Setting                           | Purpose                                                                           | Default                       |
| --------------------------------- | --------------------------------------------------------------------------------- | ----------------------------- |
| `Queued recording writes`         | How many recording save jobs the write queue accepts behind its first job         | `100`                         |
| `Runs kept per workflow endpoint` | Choose whether to keep every run for each endpoint or keep only the newest N runs | `Keep latest runs: 100`       |
| `Days to keep recordings`         | Choose whether to keep recordings forever or delete them after N days             | `Keep for some time: 14 days` |

The queue counts one head plus the configured pending writes. With the default
limit, four active recordings leave room for 97 waiting jobs. Published workflow
endpoints can also hand off up to 128 settled captures or 128 MiB per process
while the queue is full. Both stages share the [recording memory budget](recording-durability.md#numeric-bounds).
When either the handoff capacity or the memory budget runs out, live execution
continues and the server reports the rejected recording.

The legacy `RIVET_RECORDINGS_MAX_PENDING_WRITES`, `RIVET_RECORDINGS_MAX_RUNS_PER_ENDPOINT`, and `RIVET_RECORDINGS_RETENTION_DAYS` env vars are ignored so runtime retention policy comes only from the App Settings UI.

The remaining recording behavior is controlled by env vars:

| Variable                                   | Purpose                                                           | Default                      |
| ------------------------------------------ | ----------------------------------------------------------------- | ---------------------------- |
| `RIVET_RECORDINGS_ENABLED`                 | Enable workflow recording persistence                             | `true`                       |
| `RIVET_RECORDINGS_COMPRESS`                | Trace encoding (`br`, `gzip` or `identity`; `br` is managed-only) | Managed: `br`; local: `gzip` |
| `RIVET_RECORDINGS_GZIP_LEVEL`              | Gzip compression level                                            | `4`                          |
| `RIVET_RECORDINGS_INCLUDE_PARTIAL_OUTPUTS` | Include partial outputs in recorder payloads                      | `false`                      |
| `RIVET_RECORDINGS_INCLUDE_TRACE`           | Include trace data in recorder payloads                           | `false`                      |
| `RIVET_RECORDINGS_DATASET_MODE`            | Dataset snapshot mode (`none` or `all`)                           | `none`                       |
| `RIVET_RECORDINGS_MAX_TOTAL_BYTES`         | Global compressed-byte cap across recordings (`0` disables)       | `0`                          |

Managed Brotli uses fixed quality 4 and leaves shared project and dataset
compression unchanged. Deploy compatible readers before enabling new writes.
Existing objects are not automatically recompressed.

Operational defaults are intentionally conservative:

- recordings are enabled and compressed by default
- partial outputs and trace capture are disabled by default
- dataset snapshots are disabled by default
- retention cleanup runs automatically

The entry point in `recording-storage.ts` enforces `RIVET_RECORDINGS_DATASET_MODE` for every recording surface, including hosted editor uploads and cross-project Subgraph child runs. Callers may upload a dataset snapshot to reconstruct a run, but with the default `none` policy no replay dataset artifact is persisted. The API also avoids allocating a child recorder when recording is disabled and applies the configured partial-output and trace capture flags when recording is enabled.

The project publication snapshot API includes Saved-latest cross-project Subgraph target IDs alongside the authoritative draft revision and publication version. New managed endpoint releases freeze the effective selections at Publish. Authoring and independent publication surfaces retain their current reference policies. Recording index and metadata readers must round-trip the `subgraph_project` execution surface and exclude it from endpoint/web-app run statistics; child and caller recording identities share the request/editor correlation key when both were captured.

The per-endpoint cap groups by workflow id plus historical endpoint name, preserving independent allowances when a slug is later reused by another project. Managed cleanup deletes matching Postgres rows transactionally and removes their recording/replay objects after commit; concurrent replicas delete blobs only for rows they actually claimed. Per-endpoint and age cleanup stays workflow/endpoint-scoped on ordinary managed writes, while startup reconciliation and the optional global byte cap inspect the full recording metadata set.

## Recording index and API shape

The API reads run metadata from PostgreSQL and loads recording and replay
artifacts from object storage. The recording repository also supplies run
evidence when requested. History and search capture the workflow, page and
filters before waiting for storage. Searches keep the caller's original
cancellation signal. The first filtered page counts
unsearchable runs when evidence is requested.

The API supports the following operations.

- workflow summaries ordered by most recent run
- per-workflow run pagination
- bad-only filtering, where `status=failed` includes both `failed` and `suspicious`
- optional input filtering against root recordings' captured workflow request or graph action input; expanding a matching root shows linked sub-runs regardless of their own inputs or statuses
- artifact lookup by `recordingId`
- single-run deletion by `recordingId`

The workflow summary and ordinary run pages are metadata-only reads. They do not read compressed recording/replay payloads, and the workflow summary omits project graph/node statistics and aggregate web-app publication status that the recordings modal does not display. Full recording or replay artifacts are loaded only when the user opens a run; input filtering reads recording artifacts incrementally because the predicate depends on captured input data. It fetches only a bounded newest-first metadata window, probes the newest artifact before concurrent older candidates, and continues through a cursor instead of loading a workflow's complete history into the API process.

### Workflow tree and recording catalog

The tree reads folders, project revision summaries and web-app publications
from PostgreSQL. The recording selector uses metadata counts and timestamps.
Neither listing requires reading replay objects. The headless
`managed-workflow-tree.spec.ts` fixture checks the tree after a reload and
paginates a project with 10,000 PostgreSQL recording rows and no replay objects.

Both `/recordings/workflows` and its compatibility alias expose
`Server-Timing: recording_catalog;dur=...` for backend selector work, and
`x-duration-ms` for total route response-header preparation. These timings include
backend initialization when needed, but exclude earlier auth/proxy/network wait.
They help compare the same production request before and after deployment;
neither measurement requires logging project contents or resetting storage.

Recorder serialization and storage remain background work so they do not inflate endpoint response timing. Graceful API shutdown drains queued recording writes after active WebSocket actions are interrupted and their terminal hooks have run, then closes managed workflow storage. This protects accepted recordings during normal Docker/Kubernetes rollouts; forced process termination and queue overflow remain explicit loss boundaries and are logged.

The main recordings routes are:

- `GET /api/workflows/recordings/workflows`
- `GET /api/workflows/recordings/runs` for the globally ordered Any scope, with the same page/status/input parameters as a workflow query
- `GET /api/workflows/recordings/workflows/:workflowId/runs?page=1&pageSize=20&status=all|failed&inputPath=$.foo&inputOperator=%3D%3D&inputValue=bar&inputCursor=0`
- `GET /api/workflows/recordings/:recordingId/sub-runs?page=1&pageSize=100` for unfiltered linked-child metadata anchored to a retained non-Subgraph primary; this route does not load replay artifacts
- `GET /api/workflows/recordings/:recordingId/recording`
- `GET /api/workflows/recordings/:recordingId/replay-project`
- `GET /api/workflows/recordings/:recordingId/replay-dataset`
- `DELETE /api/workflows/recordings/:recordingId`
- `GET /api/workflows/run-statistics/targets?surface=endpoint&groupBy=endpoint` for historical endpoint names, `groupBy=project` for project IDs (also the compatibility default), or `surface=web_app` for actions
- `POST /api/workflows/run-statistics/query`

`GET /api/workflows/recordings` still exists as a compatibility alias for the workflow-list response, but the dashboard uses `/recordings/workflows`.

## Recording browser

Use [Run recordings and playback](recording-browser.md) for grouping, filters,
deletion, diagnostic fields, read-only tabs and replay recovery. See
[Run statistics](recording-search-performance.md#run-statistics-by-endpoint-and-project)
to follow an endpoint when its backing project changes.

## Project rename, move, and delete behavior

- **Folder rename/move**
  - recomputes every affected project path under that folder
  - returns `movedProjectPaths` so the dashboard/editor bridge can retarget already-open tabs
  - does not create new workflow IDs or copy project contents
- **Folder delete**
  - succeeds only when the folder is empty
  - leaves project deletion and recording cleanup to the explicit project action
- **Project rename/move**
  - a project rename changes only the catalog name and storage path; it does not
    rewrite project YAML, create a draft revision, or alter a published snapshot
  - renaming or moving a project to its existing location leaves the tree unchanged
  - published endpoints and web apps retain the same immutable revision, so a
    rename alone leaves them callable and published
  - hosted editor titles are derived from normal project paths, so open and
    subsequently opened tabs display the new name without a content mutation;
    a later real project save may persist the normal filename/title alignment
    and therefore correctly become unpublished changes
- **Duplicate**
  - creates a new workflow ID from the chosen saved draft or published snapshot and remaps its datasets
  - leaves publications and recordings with the source workflow
- **Upload**
  - creates an unpublished workflow with a new identity and the final saved name
- **Download**
  - reads either the saved live project file or the published snapshot
  - never downloads unsaved editor state
  - excludes datasets, publication history and recordings from the single-project download
- **Delete**
  - removes the saved workflow, versions and associated recordings after the publication checks
  - queues unreferenced project, dataset, recording and replay blobs for cleanup

## Source owners

| Area | Entry point |
| --- | --- |
| Dashboard review and mutations | [Review](../../packages/studio-server-web/dashboard/useProjectPublicationReview.ts) and [actions](../../packages/studio-server-web/dashboard/useProjectSettingsActions.ts) |
| HTTP routes and reviewed-state validation | [Publication routes](../../packages/studio-server-api/src/routes/workflows/publication-http.ts) and [policy](../../packages/studio-server-api/src/routes/workflows/publication-policy.ts) |
| PostgreSQL changes | [Publication repository](../../packages/studio-server-api/src/routes/workflows/managed/publication.ts) |
| Request processing | [Workflows](../../packages/studio-server-api/src/routes/workflows/execution.ts), [web apps](../../packages/studio-server-api/src/routes/workflows/web-app-http.ts) and [action sockets](../../packages/studio-server-api/src/web-app-action-websocket.ts) |
| Shared data shapes | [Workflow types](../../packages/studio-server-shared/workflow-types.ts) and [recording types](../../packages/studio-server-shared/workflow-recording-types.ts) |
