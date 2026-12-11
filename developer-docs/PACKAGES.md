# Package Reference

> Detailed package-by-package reference for the current monorepo.

## Version update 2026-12-10 — editor interactions and Decision AI fixes

Review covers changes through `36322b338`. App, the public npm family, and all
five Studio Server packages last changed version in `c274a569f`. App Executor
and Docs last changed version in `992e8987b`. Each track is compared with its
own actual version change, including compatible bundled runtime updates.

| Packages | Version | Reason |
| --- | --- | --- |
| Editor app | `2.41.2` → `2.42.0` | Adds physical-key B Databus connection previews and Comment body click-through. Includes input-lock/key-release safeguards and recovery of idle editor executor handoffs. |
| Core, Node, CLI, Evaluations | `2.36.2` → `2.36.3` | Core fixes Decision AI State preparation for undefined values while preserving validation, resource budgets and evidence safety. Node has retained-executor fixture changes, with no package-local runtime changes. All four follow public npm lockstep and carry the compatible Core fix. CLI and Evaluations have no package-local changes. |
| All five Studio Server packages | `1.48.1` → `1.49.0` | Web adds independently collapsible Workflow events panels and includes the shared editor improvements. API fixes borrowed PostgreSQL recording-operator settlement, lost-lock session fencing and restore/cleanup boundaries. Other web changes cover retained browser diagnostics and reliable executor envelope decoding. Bootstrap, executor and shared have no package-local changes and follow Server product lockstep. |
| App Executor | `2.25.1` → `2.25.2` | Rebuilds with bundled Core/Node updates, including Decision AI State fixes and the intervening DOMPurify security update. No package-local source changes since its own last bump. |
| Docs | unchanged at `2.34.0` | No changes under `packages/docs` since its last bump; developer-documentation changes do not require a Docs package release. |

Tauri/Cargo metadata follows App `2.42.0`; the CLI Docker fallback follows the
public npm version `2.36.3`. Existing `workspace:^` dependency ranges remain
valid. No schema, migration, Helm chart, dependency or lockfile change is
required. These are prepared package versions; publication and deployment
retain their separate validation and authorization requirements.

## Version update 2026-12-04 — Combine events and debugger fixes

Review covers changes through `ff02261c1`. Most tracks last changed version
in `16b797baa`; Server bootstrap was aligned in `69391b6e7`, and Docs last
changed version in `904be93e5`. Compare each track with its own baseline.

| Packages | Version | Reason |
| --- | --- | --- |
| All five Studio Server packages | `1.47.0` → `1.48.0` | Adds Combine events, source/key/column selection, saved combinations and CSV export. API, shared and web have implementation changes. Bootstrap and executor follow the required Server product version. Includes the bounded rollout-capacity, disk-admission and source-check repairs in the release tooling. |
| Core, Node, CLI, Evaluations | `2.36.0` → `2.36.1` | Node fixes resumable debugger preview sizing while preserving actual results. Core has only compatible lint/type cleanup. CLI and Evaluations are unchanged release companions under public npm lockstep. |
| Editor app | `2.41.0` → `2.41.1` | Fixes omitted-value display and parsed-source reconstruction, connects Record event documentation, and removes native test fixture collisions. |
| App Executor | `2.25.0` → `2.25.1` | Rebuilds with the corrected bundled Node runtime. No package-local implementation change. |
| Docs | `2.33.2` → `2.34.0` | Adds Record event and Combine events guidance and expands current search, project relationship, recording, evaluation and web-app instructions. |

Desktop Tauri/Cargo metadata follows App, and the CLI Docker fallback follows
the public npm family. Existing `workspace:^` dependency ranges remain valid.
These updates change no dependency versions, migration/schema contract or Helm
chart metadata. Publication and deployment require their existing separate gates.

## Version update 2026-11-29 — execution isolation and publication reliability

App Executor last changed version in `aa50e6a79`; the other release tracks last
changed in `6bff66b76`. This review covers subsequent changes through `f6322ce63`.

| Packages                        | Version             | Changes since the last bump                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All five Studio Server packages | `1.45.0` → `1.46.0` | Adds supervised process isolation for hosted graph execution, recording Subgraph names, sub-run sorting and diagnostics, richer publication/reference navigation and simpler fresh bundle downloads. Includes resource-history, recording/playback and publication-validation fixes, plus removal of retired local serving implementations. All five packages have local changes and keep the product version. |
| Core, Node, CLI, Evaluations    | `2.34.1` → `2.35.0` | Core adds optional recorded Subgraph display metadata and public Node Library inspection/materialization helpers. Node adds debugger attachment/proxy and web-app action lifecycle extension APIs. CLI and Evaluations have no package-local implementation changes and follow public npm lockstep.                                                                                                            |
| App                             | `2.39.3` → `2.40.0` | Adds recorded Subgraph project/graph-name presentation. Fixes recording import/replacement ownership and preserves Node Library definitions or effective nodes across graph/node transfer and standalone export.                                                                                                                                                                                               |
| App Executor                    | `2.24.2` → `2.24.3` | Compatible rebuild with the changed bundled Core/Node implementations; no package-local source changes since its last version bump.                                                                                                                                                                                                                                                                            |
| Docs                            | `2.33.1` → `2.33.2` | Clarifies the existing Published endpoint revision history label in the user guide; no new documentation-site feature.                                                                                                                                                                                                                                                                                         |

The additive SDK and App/Server capabilities warrant minor releases. The executor
rebuild and documentation correction warrant patch releases. The supported Server
entry point already required PostgreSQL/managed storage at the version baseline;
removing unreachable local serving implementations does not remove a supported
serving configuration. Explicit offline backup/import compatibility remains.

Tauri/Cargo metadata follows App, and the CLI Docker fallback follows the public
npm family. Dependency ranges, managed schema 23 and Helm metadata are unchanged.
Captured web-app releases and per-app history remain
[deferred future work](studio-server/published-revision-history-plan.md#future-work-captured-web-apps-deferred).
These versions do not imply publication, deployment or hosted qualification.

See [release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-29)
for the metadata and security checks.

## Version update 2026-11-26 — recording storage and reliability

Every release track last changed version in `aa50e6a79`. This review covers
subsequent changes through `0c5068b89`, including the changes already delivered
with the November 23 Server rollout and the later controller/deployment repairs.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| All five Studio Server packages | `1.44.0` → `1.45.0` | Adds Brotli recording storage and guarded recompression; improves public endpoint admission, retention leases, OAuth and Hosted Evaluation ownership; refactors recordings, upgrade, publication, scheduling and merge controllers; fixes bundle regeneration and queued mutation admission. API, bootstrap, shared and web changed; executor is a required product companion. |
| Core, Node, CLI, Evaluations | `2.34.0` → `2.34.1` | Evaluations fixes compound resource-key collisions and inherited-property synchronization versions. Core, Node and CLI have no package-local changes and follow the public npm lockstep policy. |
| App | `2.39.2` → `2.39.3` | Fixes fullscreen-output controls blocked by transparent toolbar space, includes patched Rust URL dependencies and picks up the compatible Evaluations fixes. |
| Docs | `2.33.0` → `2.33.1` | Corrects the Run statistics menu label in the recording guide. |
| App Executor | `2.24.2` (unchanged) | No package-local changes or changes to its bundled Core/Node implementations; the Evaluations fixes do not enter this sidecar. |

The Server's compatible recording-storage capabilities warrant a minor release.
The other changed tracks contain compatible fixes. Tauri/Cargo metadata and the
CLI Docker fallback follow their owning manifests. Existing `workspace:^`
dependency ranges remain valid; managed schema 23 and Helm metadata are unchanged.

See [release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-26)
for the metadata checks. These versions do not imply publication, deployment or
hosted performance qualification. The investigated browser timeout and native
allocation failures remain explicitly
[unresolved](studio-server/bundle-merge-controller-refactor-plan.md#investigation-of-intermittent-local-validation-failures---2026-11-26).

## Version update 2026-11-21 — bounded recording memory and request admission

All runtime tracks last changed versions in `4c4d7b934`; Docs last changed in
`385c0441a`. This review covers subsequent changes through `33623f74f`.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.33.0` → `2.34.0` | Core adds optional host capture accounting and explicit recording discard APIs, preserves recording formats, improves serialization, and releases unused HTTP response bodies. Node, CLI and Evaluations follow the required public npm family version. |
| All five Studio Server packages | `1.43.0` → `1.44.0` | API adds bounded HTTP upload waiting and recording capture accounting, reserves execution capacity before expensive preparation, and bounds sharing of settings checks. Web has test changes; web, bootstrap, executor and shared follow the product version. |
| App | `2.39.1` → `2.39.2` | Rebuilds Desktop with the updated Core; package-local changes are test consolidation. |
| App Executor | `2.24.1` → `2.24.2` | Rebuilds the bundled executor with the updated Core; no package-local implementation changes. |
| Docs | `2.32.0` → `2.33.0` | Adds guidance for bounded upload admission and HTTP response-body cleanup. |

The public API additions and Server capabilities warrant minor releases;
Desktop and its executor are compatible runtime rebuilds. Tauri/Cargo metadata
and the CLI Docker fallback follow their owning manifests. Existing
`workspace:^` dependency ranges remain valid. This version update adds no
dependency, recording-format, managed-schema or Helm metadata change.

See [release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-21)
for checks. Version preparation does not close the recording
[performance gate](studio-server/recording-latency-repair-plan.md) or imply
publication or deployment.

## Version update 2026-11-20 — shared recording snapshots

App and Studio Server last changed versions in `385c0441a`. The public npm
family and App Executor last changed versions in `3105c6eaf`. This review
covers changes through `80631cd00` and the recording snapshot changes.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| All five Studio Server packages | `1.42.0` → `1.43.0` | Managed recordings share project snapshots and compact saved history automatically after the schema 23 cutover. This release also preserves the selected project on recordings refresh and always captures dependencies on managed endpoint publication. Bootstrap, executor and shared follow the product version. |
| Core, Node, CLI, Evaluations | `2.32.0` → `2.33.0` | Core adds replay snapshot serialization and project ID rebinding. Node, CLI and Evaluations follow the public npm family version. |
| App | `2.39.0` → `2.39.1` | Rebuilds Desktop with the updated Core. |
| App Executor | `2.24.0` → `2.24.1` | Rebuilds the bundled executor with the updated Core. |

See [release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-20)
for checks and the deployment requirements.

## Version update 2026-11-19 — frozen endpoint releases

App, Docs, and Studio Server last changed versions in `a2de21b30`. This review
covers their subsequent changes through `2dd81bf71`.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| App | `2.38.1` → `2.39.0` | Adds read-only History preview to the shared editor, including navigation between frozen Subgraph targets and protection for ordinary editor tabs. |
| All five Studio Server packages | `1.41.0` → `1.42.0` | Adds frozen endpoint dependencies, dependency status in the project tree, and Restore that preserves editable drafts. API, shared and web implement the feature. Bootstrap and executor follow the product version. |
| Docs | `2.31.0` → `2.32.0` | Adds instructions for frozen endpoint releases, reference indicators, History preview, and Restore. |

Core, Node, CLI and Evaluations share `2.32.0`. App Executor is `2.24.0`. Their
latest package changes are included in `3105c6eaf`. See
[release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-19).

## Version update: 2026-11-18 — live deployment controls and resource monitoring

Every track's last actual version-changing commit is `3105c6eaf`. This review
includes committed changes through `bef3bd9c6` and the pending settings and
monitoring fixes.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| App | `2.38.0` → `2.38.1` | Compatible fixes keep fullscreen node outputs owned by their project/recording tab and prevent stale navigation or close callbacks from affecting another tab. The desktop audit-policy renewal adds no app feature. |
| All five Studio Server packages | `1.40.0` → `1.41.0` | Adds live published-execution concurrency and built-in CPU/RAM monitoring; includes recording/statistics layout improvements, settings navigation and terminology, scoped monitoring charts/cards, the resource-view switcher and CPU baseline fixes. API, shared and web change locally; bootstrap and executor follow product lockstep. |
| Docs | `2.30.0` → `2.31.0` | Adds guidance for live concurrency, resource monitoring and the revised recording/statistics controls. |
| Core, Node, CLI, Evaluations | Remain `2.32.0` | No package-local changes or public-family dependency changes since the last bump. |
| App Executor | Remains `2.24.0` | No local implementation changes or new Core/Node release to bundle. |

App is a patch release; the new Server capabilities and documentation warrant
minor releases. Desktop Tauri/Cargo metadata follows App. Existing `workspace:^`
dependencies, public-family versions, CLI Docker fallback and Yarn resolutions
remain unchanged. Schema 21 is part of the implemented monitoring feature;
versioning itself adds no migration or Helm metadata change. These versions are
prepared locally, not published or deployed. See
[release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-18).

## Version update: 2026-11-16 — Data Bus ordering and recording statistics

The last actual version-changing commit for every package is `4a43b4745`.
This review covers subsequent changes through `80d0f48c2`.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| App | `2.37.0` → `2.38.0` | Adds saved Data Bus channel ordering with drag/keyboard controls; fixes Passthrough labels, Boolean output styling and empty-folder deletion; improves Subgraph picker sizing and selected labels. |
| Core, Node, CLI, Evaluations | `2.31.0` → `2.32.0` | Core adds optional channel-order metadata, serialization and instance-local preservation. Node, CLI and Evaluations follow public-family lockstep without package-local implementation changes. |
| App Executor | `2.23.0` → `2.24.0` | Source-bundled companion for the updated Core model and serialization; no package-local implementation or sidecar protocol changes. |
| All five Studio Server packages | `1.39.0` → `1.40.0` | Adds project paths and richer Run statistics charts/controls; enables asynchronous durable recording evidence by default for new managed installations; includes restore, comparison and shared-editor fixes. API, shared and web change locally; bootstrap and executor are lockstep companions. |
| Docs | `2.29.0` → `2.30.0` | Documents Data Bus ordering, adopted Passthrough names and the managed recording-durability default. |

These are compatible minor releases. Desktop Tauri/Cargo metadata follows App,
and the CLI Docker fallback follows the public family. Existing dependency
ranges, database schema and Helm chart metadata remain unchanged. Versioning
does not deploy or change an installation's recording configuration. See the
[release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-16).

## Version update: 2026-11-15 — recording evidence, runtime snapshots and bundle tools

Each package's last actual version bump is `d02b3c656`. This review includes
committed changes through `e120aa379` and the pending comparison, menu and
Project Settings refinements.

| Packages                        | Version             | Changes since the last bump                                                                                                                                                                                                                                                                   |
| ------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App                             | `2.36.1` → `2.37.0` | Adds optional recording-evidence lifecycle hooks and editor integration; ships the new Snap 1.2 choice/default, empty-prompt handling and shared submenu arrow refinements.                                                                                                                   |
| Core, Node, CLI, Evaluations    | `2.30.0` → `2.31.0` | Core adds Snap 1.2, keeps deprecated Snap 1.1 selectable, filters empty prompt messages safely and corrects paired-project comparison. Node, CLI and Evaluations have no package-local source changes and follow public-family lockstep.                                                      |
| App Executor                    | `2.22.0` → `2.23.0` | Adds the optional run-settlement observer and supports pinned runtime-library ownership; bundles the new Core release.                                                                                                                                                                        |
| All five Studio Server packages | `1.38.1` → `1.39.0` | Adds asynchronous recoverable recording evidence and truthful history/statistics states; pins immutable runtime-library releases; improves bundle statuses, menus, comparison and settings. All five workspaces change locally; HTTP/storage/controller refactors preserve existing behavior. |
| Docs                            | `2.28.1` → `2.29.0` | Documents pending/unavailable recording evidence, search/statistics limits, Snap 1.2 and empty-prompt behavior.                                                                                                                                                                               |

These are compatible feature releases. Desktop Tauri/Cargo metadata follows App;
the CLI Docker fallback follows the public family. Existing workspace dependency
ranges remain valid. Versioning itself adds no database migration, chart change,
dependency upgrade or activation of the local execution-isolation prototype.
Publication and deployment remain separate actions. See
[release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-15).

## Version update: 2026-11-13 — executor recovery and failed recordings

All package baselines are the last version-changing commit, `dca880e38`. Review
through `b5688d08c` covers the executor-session recovery, failed-run recording,
bundle-comparison refinements and accompanying CI fixes.

| Packages                        | Version             | Changes since the last bump                                                                                                                                                                                                           |
| ------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App                             | `2.36.0` → `2.36.1` | Repairs preview executor resume, bounded recovery, terminal node state and comparison navigation/inspection behavior.                                                                                                                 |
| Core, Node, CLI, Evaluations    | `2.29.0` → `2.30.0` | Core exports the additive reliable executor-session protocol; Node supports its negotiated delivery, receipts and recovery. CLI and Evaluations follow the public-family lockstep policy.                                             |
| App Executor                    | `2.21.0` → `2.22.0` | Bundles the updated Core/Node runtime; its retirement fixture was also corrected.                                                                                                                                                     |
| All five Studio Server packages | `1.38.0` → `1.38.1` | Preserves exhausted-chain and other failed-run recordings, separates queue observations from admission, and fixes comparison controls/session persistence. API/Web/Shared change locally; Bootstrap/Executor follow product lockstep. |
| Docs                            | `2.28.0` → `2.28.1` | Corrects the existing comparison instructions for setup-only matching/swapping and explicit exit behavior.                                                                                                                            |

The public API additions warrant a minor release; fixes to existing app/server
behavior and instructions use patch releases. Desktop Tauri/Cargo metadata and
the CLI Docker default remain synchronized. These version changes do not change
dependencies, database schemas or Helm chart versions. See the
[release preparation](BUILD-AND-CI.md#prepared-release-versions-2026-11-13)
for validation.

## Version update: 2026-11-12 — editable bundle comparison

The actual version baselines are `54c429551` for App, the public runtime family
and App Executor, `488019eb9` for Docs, and `5b3a3fae7` for Studio Server. This
preparation covers subsequent changes through `3551e25c7` and the current
Download bundle UI/status fixes.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| App | `2.35.0` → `2.36.0` | Adds hosted comparison ownership and reference definitions, editable Newer projects, read-only removed/Older-only inspection, and navigation/save/recovery preservation. |
| Core, Node, CLI, Evaluations | `2.28.0` → `2.29.0` | Core adds optional side-aware comparison identity equivalence and preserves raw inspector values. Node, CLI and Evaluations have no package-local implementation changes and follow public-family lockstep. |
| App Executor | `2.20.0` → `2.21.0` | Source-bundled companion for the updated Core API; no package-local implementation or separate sidecar protocol change. |
| All five Studio Server packages | `1.37.1` → `1.38.0` | Adds bounded bundle comparison reads, matching and two-bundle navigation, editable comparison sessions and shared bridge contracts, plus compatible export-progress/copy fixes. API/Web/Shared change locally; Bootstrap/Executor remain product companions. |
| Docs | `2.27.0` → `2.28.0` | Adds the bundle-comparison user journey and interface overview link. |

The new capabilities are compatible additions, warranting minor releases.
Desktop Tauri/Cargo metadata follows App, and the CLI Docker fallback follows
the public family. Workspace dependency ranges, Yarn resolutions, chart metadata
and managed schema versions remain independent. The root workspace has no version.
See the [prepared release summary](BUILD-AND-CI.md#prepared-bundle-comparison-release-versions-2026-11-12)
for validation commands. These metadata edits do not publish or deploy a release.

## Version update: 2026-11-12 — recording search and modal responsiveness

The last actual version change for App, the public runtime family, App Executor
and Studio Server was `54c429551`. This review includes subsequent commits
through `e2c1fa42f` and the accompanying Run recordings loading/CI fixes. Docs last
changed version in `488019eb9`.

| Packages                        | Version             | Changes since the last bump                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All five Studio Server packages | `1.37.0` → `1.37.1` | API optimizes existing recording searches, request-ID caching, metadata reads and concurrent pool cleanup. Web removes catalog/initial-page waits before filtering and preserves session ownership, counts, deletion and replay. Bootstrap, Executor and Shared have no package-local changes and follow the product lockstep contract. |
| App                             | Remains `2.35.0`    | No package-local changes.                                                                                                                                                                                                                                                                                                               |
| Core, Node, CLI, Evaluations    | Remain `2.28.0`     | No package-local changes; the public npm family and CLI Docker fallback remain aligned.                                                                                                                                                                                                                                                 |
| App Executor                    | Remains `2.20.0`    | No package-local changes or changed bundled Core/Node runtime.                                                                                                                                                                                                                                                                          |
| Docs                            | Remains `2.27.0`    | No changes under `packages/docs`; developer documentation is a separate area.                                                                                                                                                                                                                                                           |

These are compatible performance and correctness fixes, so Studio Server receives
a patch increment. No desktop/native metadata, dependency ranges, Yarn
resolutions, Helm metadata or managed schema versions change. See the
[prepared release summary](BUILD-AND-CI.md#prepared-release-versions-2026-11-12)
for consistency checks; package metadata preparation does not deploy the server.

## Version update: 2026-11-11 — bundle merging and automatic Subgraph ports

App, the public runtime family, App Executor and all five Studio Server packages
last changed versions in `8165d45f4`. This preparation covers subsequent commits
through `c1073e833` and the accompanying Subgraph-default, merge-validation
and CI fixes. The documentation site last changed version in `488019eb9` and has
no package-local changes.

| Packages                        | Version             | Changes since the last bump                                                                                                                                                                                                                                                                  |
| ------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App                             | `2.34.0` → `2.35.0` | Separate LLM/Decision AI spend in Run Activity, a timed Delete anyway action, automatic referenced-graph port adoption, navigation fixes and patched bundled SQLite.                                                                                                                         |
| Core, Node, CLI, Evaluations    | `2.27.1` → `2.28.0` | Core adds shared cost projection and optional bundle caller provenance, adopts current Subgraph ports, preserves surviving wire/default ownership and improves missing-target diagnostics. Node, CLI and Evaluations have no package-local source changes and follow public-family lockstep. |
| App Executor                    | `2.19.1` → `2.20.0` | Source-bundled companion for the updated Core capabilities; no package-local source or separate sidecar protocol change.                                                                                                                                                                     |
| All five Studio Server packages | `1.36.0` → `1.37.0` | Adds saved-project bundle merging, suggested correspondence, merge review and drag/drop, plus compatible export diagnostics and local launcher restart fixes. API/Web/Shared change locally; Bootstrap/Executor remain release companions.                                                   |
| Docs                            | Remains `2.27.0`    | No source changes under `packages/docs`; developer-doc changes do not bump the documentation-site package.                                                                                                                                                                                   |

The feature changes warrant minor increments. Companion versions follow the
existing release tracks without claiming independent new features. Desktop
Tauri/Cargo metadata follows App, and the CLI Docker fallback follows the public
family. Workspace dependency ranges, Yarn resolutions, Helm metadata and managed
schema versions remain independent of these package-version edits.

See the [prepared release summary](BUILD-AND-CI.md#prepared-release-versions-2026-11-11)
for metadata checks. Publication and deployment remain separate operations.

## Version update: 2026-11-09 — graph-reference indexing and project navigation

Every track last changed versions in `488019eb9`. This preparation covers the
subsequent committed changes through `70d83c638`.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| App | `2.33.0` → `2.34.0` | Cross-project PgUp/PgDn history, external Subgraph context menus and port ordering, short node-ID search, fixed workspace tabs and reference-check coverage diagnostics. |
| Core, Node, CLI, Evaluations | `2.27.0` → `2.27.1` | Core fixes caller port ordering after external inputs/outputs are renamed by using stable port IDs. Node, CLI and Evaluations have no package-local changes and follow the required public-family lockstep. |
| App Executor | `2.19.0` → `2.19.1` | Source-bundled Core fix; no package-local changes or sidecar protocol addition. |
| All five Studio Server packages | `1.35.0` → `1.36.0` | Adds indexed incoming-reference checks, bounded operator backfill and optional coverage/history bridge fields; fixes project-tree startup, HTTP retirement and Service handoff continuity; includes rollout, retained-staging and capacity hardening. API/Web/Shared change locally; Bootstrap/Executor are lockstep companions. |
| Docs | Remains `2.27.0` | No changes under `packages/docs` since its last bump. Developer documentation is maintained separately. |

App and Studio Server gain compatible capabilities, while the public runtime
and bundled executor receive a compatible fix. Tauri/Cargo metadata follows App;
the CLI Docker fallback follows the public family. Existing workspace dependency
ranges, Yarn resolutions and Helm metadata retain their independent contracts.
Managed schema 19 is already part of the implementation; package versioning adds
no further migration. Existing production revisions still need the explicit
[reference backfill](studio-server/graph-reference-check-plan.md#operating-the-backfill);
automatic post-rollout indexing remains pending.

See the [prepared release summary](BUILD-AND-CI.md#prepared-release-versions-2026-11-09)
for metadata checks. These versions prepare a release; publication and deployment
remain separate operations.

## Version update: 2026-11-04 — Decision AI, recording inspection and faster updates

All tracks last changed versions in `2ec2b7085`. This preparation covers the
subsequent source changes through `be4119e95`, including the project-tree
recording action committed in `21757fd33`.

| Packages | Version | Changes since the last bump |
| --- | --- | --- |
| App | `2.32.0` → `2.33.0` | Joey-1 authoring, model sizes and a single selected default model; model-scoped cache guidance and cache-pricing controls; bounded session-local debugger history and reconnect/follow behavior; thicker highlighted graph connections. |
| Core, Node, CLI, Evaluations | `2.26.0` → `2.27.0` | Core adds Baseten Joey-1, OpenAI Decision AI cache-read/write accounting and optional debugger history/event-position protocol fields. Node, CLI and Evaluations have no package-local source changes and follow the required public-family lockstep. |
| App Executor | `2.18.0` → `2.19.0` | Source-bundled companion for the new Core model, accounting and debugger protocol; no package-local source or separate sidecar protocol change. |
| All five Studio Server packages | `1.34.0` → `1.35.0` | Adds project-scoped Inspect recordings with the Project picker; repairs mixed-version debugger history isolation; includes request-continuity, rollout recovery, faster worker/frontend handoffs, retained staging and unchanged-proxy image reuse tooling. API/Web change locally; Bootstrap/Executor/Shared are unchanged lockstep companions. |
| Docs | `2.26.0` → `2.27.0` | Documents Joey-1, simplified model selection, cache accounting and session-local debugger history/reconnect behavior. |

Compatible capabilities and optional protocol fields warrant minor increments;
no major-version interface break was identified. Companion bumps include the
updated runtime without claiming independent new features in every package.
Tauri/Cargo metadata follows App and the CLI Docker default follows the public
family. Workspace dependency ranges and Yarn resolutions remain unchanged.

This version preparation does not publish packages, enable optional rollout
features, change Helm/schema metadata or deploy to GCP. New rollout timings and
provider qualification remain separate from local validation. See the
[prepared release summary](BUILD-AND-CI.md#prepared-release-versions-2026-11-04)
and [rollout implementation status](studio-server/archive/rolling-update-performance-plan.md).

## Version update: 2026-10-29 — isolated debugging and scoped cost inspection

Every track last changed versions in `ee0748968`. This update covers subsequent
commits through `2edd4a77c`; use that range, not just the latest debugger commit,
when reviewing the release contents.

| Packages                        | Version             | Changes since the last bump                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App                             | `2.31.0` → `2.32.0` | Managed debugger channels, follow/pin run selection, exact controls/prompts and canonical member display; latest-root-only bundle history, persistent graph-tree search and AI Cost node presentation.                                                                                                                                               |
| Core, Node, CLI, Evaluations    | `2.25.0` → `2.26.0` | Additive managed-debugger protocol types and optional Node hosting hooks; AI Cost node with per-project-subtree LLM/Decision AI accounting, pricing/accounting fixes. CLI and Evaluations have no package-local source changes and follow the required public-family lockstep.                                                                       |
| App Executor                    | `2.17.0` → `2.18.0` | Source-bundled Core/Node companion for the new node, accounting and optional debugger hooks; no separate sidecar protocol or package-local source change.                                                                                                                                                                                            |
| All five Studio Server packages | `1.33.0` → `1.34.0` | Server-side channel isolation, exact-owner controls, bounded HA replay and diagnostics; recording refresh/replay and independent statistics grouping; rolling migration policy, repeatable qualification and temporary-infrastructure lifecycle tooling. API/Web/Shared change locally; Bootstrap and Executor remain unchanged lockstep companions. |
| Docs                            | `2.25.0` → `2.26.0` | AI Cost node, recording refresh, paired debugger URLs, shared channels, run selection, prompts and history limitations.                                                                                                                                                                                                                              |

These minor increments reflect additive capabilities, not independent features in
every companion package. Managed latest controls require the scoped protocol;
older editors retain default-channel observation only. Ordinary Node execution
and generic debugger APIs retain their compatibility contracts.

Tauri/Cargo metadata follows App; the CLI Docker default follows the public
family. Existing workspace ranges and Yarn resolutions stay unchanged. Helm
metadata and managed schema numbers are not bumped by package versioning. This
is local release preparation, not publication, deployment or provider qualification.
See the [prepared release matrix](BUILD-AND-CI.md#prepared-release-versions-2026-10-29).

## Version update: 2026-10-27 — run cost statistics and persistence safety

All tracks last changed versions in `85615dc79`. This preparation includes the
subsequent commits through `3f606677f` and the pending cost-accounting, pricing
controls and statistics UI changes.

| Packages | Version | Changes since that track's last bump |
| --- | --- | --- |
| App | `2.30.0` → `2.31.0` | Optional inline/profile token-pricing controls, Decision AI model/custom-model selectors, reliable canvas-wire culling, identity-safe hosted Save As and collapsible-panel accessibility fixes. |
| Core, Node, CLI, Evaluations | `2.24.0` → `2.25.0` | Core adds run-owned AI accounting across nested/background execution, authored token-pricing overrides, Baseten Elephant/Mammoth and Liquid d1.1 models, and dataset-ownership validation/remapping. Node, CLI and Evaluations have no package-local source changes and remain required public-family companions. |
| App Executor | `2.16.0` → `2.17.0` | Rebuilt source-bundled Core/runtime companion for the accounting and provider capabilities; no separate sidecar protocol change or package-local source change. |
| All five Studio Server packages | `1.32.0` → `1.33.0` | Root cost persistence/aggregation and dual-series Cost over time, independent duration/cost grouping, guarded structural mutations and folder-parent repair, identity-safe Save As, hosted bundle-access checks, migration/deployment recovery and container/CI hardening. API/Web/Shared change locally; Bootstrap is unchanged and Executor has regression-test changes only. Both remain lockstep companions. |
| Docs | `2.24.0` → `2.25.0` | User-facing cost/coverage semantics, optional inline/profile token pricing and updated Decision AI model choices. |

These are compatible feature releases; companions need not contain independent
new features. Desktop Tauri/Cargo follows App and the CLI Docker default follows
the public family. Existing `workspace:` ranges and Yarn resolutions remain
unchanged. This version-only preparation does not change Helm metadata or add
another schema migration. The already implemented managed migrations 17/18,
rollback floor 17 and their deployment/adoption safeguards still apply; see
[deployment operation contracts](studio-server/archive/deployment-operations.md).
No packages are published and no production changes are authorized by a version
bump. See the [prepared release matrix](BUILD-AND-CI.md#prepared-release-versions-2026-10-27).

## Version update: 2026-10-25 — execution consolidation and image questions

All tracks last changed versions in `1ebeef366`. This update covers subsequent
changes through `390d5657a` plus model-gated Bounding Box questions.

| Packages                        | Version             | Changes since that track's last bump                                                                                                                                                                                                                                                |
| ------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App                             | `2.29.0` → `2.30.0` | Shared hosted/desktop policies and execution coordination, observation lifetime safeguards, lazy viewers and Run Activity improvements; bundles the new image-question and Bounding Box capabilities.                                                                               |
| Core, Node, CLI, Evaluations    | `2.23.0` → `2.24.0` | Core adds question-local image Instructions and verified Jev Bounding Box support, and consolidates child ownership/runtime registration. Node, CLI and Evaluations have no package-local source changes and remain required public-family companions.                              |
| App Executor                    | `2.15.0` → `2.16.0` | Source-bundled Core/runtime companion, with no new sidecar protocol or package-local source changes.                                                                                                                                                                                |
| All five Studio Server packages | `1.31.0` → `1.32.0` | API repository/resource ownership and shutdown hardening; Web shared-host policies, execution and loading improvements, image-question/Box authoring; hardened container dependencies. Bootstrap, Shared and Executor are lockstep companions without package-local source changes. |
| Docs                            | `2.23.0` → `2.24.0` | Question-image authoring, Bounding Box answers and provider/model limitations.                                                                                                                                                                                                      |

Minor versions reflect compatible capabilities, not a new feature in every
companion. Tauri/Cargo follows App and the CLI Docker fallback follows the public
family. Workspace ranges, lockfile resolutions, Helm metadata and database schema
versions are unchanged. This is release preparation, not publication, deployment
or live provider qualification. See the [prepared release matrix](BUILD-AND-CI.md#prepared-release-versions-2026-10-25).

## Version update: 2026-10-24 — backend overlap, recording UX and Jev images

Before this update, App, the public runtime family, App Executor and Studio Server
last changed versions in `18437156c`; Docs last changed version in `216625246`.
This update covers subsequent commits through `181b51496` plus the accompanying
Decision AI timeout removal, Jev 1.14 pricing/images, SubQ Snap integration and
diagnostic/regression hardening.

| Packages | Version | Changes since that track's last bump |
| --- | --- | --- |
| App | `2.28.2` → `2.29.0` | Adds bundle-wide local execution visibility, loaded-recording status colors, metadata and tab icons. Refines recording-only tabs, save/close safeguards and tab shortcuts; renames Classifier presentation to Decision AI without renaming serialized primitives. Includes profile extraction/timeout ownership fixes and security dependency updates. |
| Core, Node, CLI, Evaluations | `2.22.1` → `2.23.0` | Core adds experimental Jev image assets for verified 1.13/1.14 models and aliases, recognizes 1.14 pricing, adds SubQ Snap's native Decisions API, removes run-wide classifier timeouts, and hardens cancellable long retry waits. Decision AI diagnostics/profile labels and denied-access guidance are consistent across Core, Run Activity and Node's hosted inspector. Node also has a security dependency update; CLI and Evaluations are required public-family companions, not separate feature implementations. |
| App Executor | `2.14.2` → `2.15.0` | Source-bundled companion for Core's new Jev/SubQ capabilities and changed timeout behavior. Package-local changes are retirement regression tests, not a new sidecar API. |
| All five Studio Server packages | `1.30.0` → `1.31.0` | Adds opt-in singleton backend overlap, exclusive embedded-housekeeping ownership and forwarding, separate readiness reporting and recorded upgrade handovers. Includes bundle execution/routing and recording playback/metadata refinements, hosted Decision AI presentation and security/build fixes. API/Web/Shared change locally; Bootstrap has a dependency fix; Executor is a lockstep companion. |
| Docs | `2.22.0` → `2.23.0` | Documents bundle execution visibility, updated recordings, Decision AI naming/profile timing, experimental Jev images and SubQ Snap setup, including usage/pricing, access/retention and provider-specific limits. |

These feature increments follow the repository's separate release tracks; they do
not imply publication, GCP deployment or provider qualification. Important behavior
change: Decision AI run no longer exposes or honors saved `timeoutMs` or
`profileChainTimeoutMs` values, and profile extraction does not migrate them.
Profile-owned response deadlines, cancellation and resource limits remain.
Jev's image API remains experimental. Existing node type IDs and project formats
are unchanged.

Tauri/Cargo metadata follows App; the CLI Docker fallback follows the public
family. Existing `workspace:` ranges, dependency resolutions, Helm metadata and
managed schema versions are not changed by this version-only preparation.

## Version update: 2026-10-22 — compact HA and project-settings correctness

All package tracks were last bumped in `216625246`. This update covers commits
after that baseline through `4183e5fc5` and the pending save-conflict,
project-settings navigation and generated-client freshness fixes.

| Packages | Version | Changes since that track's last bump |
| --- | --- | --- |
| App | `2.28.1` → `2.28.2` | Vite/security dependency fixes and the patched source-bundled executor companion. No new desktop editor feature or package-local editor-source change. |
| Core, Node, CLI, Evaluations | `2.22.0` → `2.22.1` | Core's transitive redirect dependency is patched; Node's generated web-app client freshness check tolerates physical CRLF without accepting real content changes. Core/Node receive compatible fixes; CLI and Evaluations are required public-family companions, not new feature implementations. |
| App Executor | `2.14.1` → `2.14.2` | Rebuild companion for patched Core/Node dependency sources bundled into the sidecar; no new sidecar API or package-local implementation. |
| All five Studio Server packages | `1.29.0` → `1.30.0` | Adds the compact singleton developer-control option with embedded maintenance, execution-owned published scheduling/runtime settings, additive availability status, and drain-aware automatic scaling/deployment support. Includes HA routing-withdrawal convergence, fixture recovery, post-save conflict/reconnect fixes and publication-aware Delete navigation with accessible menu actions. API/Web/Shared changed locally; Executor/Bootstrap are lockstep companions. |
| Docs | `2.22.0` (unchanged) | No changes in the `packages/docs` site since its last bump; repository developer-doc updates are not changes to that package. |

The root workspace has no package version. The public npm family and private
Studio Server family remain separate lockstep tracks. Tauri/Cargo metadata and
the CLI Docker fallback are synchronized. Workspace dependency ranges and Yarn
workspace resolutions do not need changes for these version-only edits. Helm
metadata and the managed database schema are unchanged. These versions are
release preparation, not publication, deployment or additional HA qualification.

## Version update: 2026-10-20 — debugger reliability and bundle lifecycle

Every package track's latest version change is `c71d4b1dd`. This update covers
the subsequent commits through `6e0e9b27e` and the debugger-information,
desktop target-label and cross-surface context-menu changes. The explicit-bundle
primitive itself was already included in that baseline.

| Packages | Version | Changes since that track's last bump |
| --- | --- | --- |
| App | `2.28.0` → `2.28.1` | Repairs large-history HA Remote Debugger replay/reconnect handling and bundle observations; moves debugger details into a standard modal and resolves desktop bundle Subgraph names with wrapping and loading fallbacks. These fix/refine existing capabilities rather than adding a new desktop feature. |
| Core, Node, CLI, Evaluations | `2.21.0` → `2.22.0` | Node adds the optional `startDebuggerServer.sendBroadcast` adapter hook for ordered live delivery through the bounded replay writer. This additive public API warrants a minor release. Core, CLI and Evaluations are required public-family companions with no package-local implementation changes. |
| App Executor | `2.14.0` → `2.14.1` | Source-bundled Node debugger/runtime fix companion; no package-local implementation changes or new sidecar capability. |
| All five Studio Server packages | `1.28.0` → `1.29.0` | Adds confirmed deletion of non-empty bundles and one-click saved-version duplication; removes separate New bundle actions. Repairs conversion reference guards, hosted same-bundle Subgraph authorization, large-history HA debugger delivery and recording-query/CI selection. Includes clearer conversion errors, compact confirmation UI and context-menu/focus isolation. API/Web/Executor changed; Shared/Bootstrap are lockstep companions. |
| Docs | `2.21.0` → `2.22.0` | Updates user-facing bundle creation, immediate duplication, deletion confirmation and recovery guidance. |

The four public npm packages and five private Studio Server packages remain
lockstep within their separate families. Tauri/Cargo metadata follows App and
the CLI Docker fallback follows the public family. Internal dependencies remain
`workspace:` ranges; no dependency or Yarn lockfile changes are needed for these
version edits. Helm metadata and the managed schema contract are unchanged.
These versions prepare releases; they do not publish packages or deploy to GCP.

## Version update: 2026-10-20 — explicit bundles and guarded deployment

Every package track was last bumped in `c2e1c3bc3`. This update covers the
subsequent explicit-bundle implementation in `2d39d63ad` and the deployment-client
temporary-validation correction included in this release. Earlier graph deletion,
recording and implicit debugger-session work was already covered by that baseline.

| Packages | Version | Changes since that track's last bump |
| --- | --- | --- |
| App | `2.27.0` → `2.28.0` | Explicit bundle membership in Subgraph selection, bundle-only shared remote debugging, editable desktop bundle round trips and scope-aware project/tab metadata. |
| Core, Node, CLI, Evaluations | `2.20.0` → `2.21.0` | Core adds optional explicit workspace/member metadata and loader-version-4 validation plus same-bundle target-scope propagation. Node's existing loader consumes that contract with new round-trip coverage; CLI and Evaluations are required public-family companions, not separate feature implementations. |
| App Executor | `2.13.0` → `2.14.0` | Source-bundled runtime companion for the new Core bundle manifest/target-scope contract; no package-local implementation changes. |
| All five Studio Server packages | `1.27.0` → `1.28.0` | Adds real bundle containers, guarded folder conversion, atomic duplication/remapping, bundle export/import with preserved external snapshots, bundle-isolated Subgraph access and debugger membership. Includes tree/modal interactions, migration-writer configuration and the GKE singleton-validation launcher fix. API/Web/Shared/Executor changed; Bootstrap is a lockstep companion. |
| Docs | `2.20.0` → `2.21.0` | User-facing explicit-bundle authoring, boundaries, duplication, desktop editing and server round-trip guidance. |

These are compatible feature releases, so use minor increments. Keep the four
public npm packages and five private Studio Server workspaces lockstep within
their separate families. Tauri/Cargo follows App; the CLI Docker fallback follows
the public family. Workspace ranges and third-party dependencies are unchanged;
no Yarn lockfile change is needed. This version bump does not change the existing
managed schema16 contract or Helm metadata. Publication/CI and production
deployment are separate steps: pushing develop does not upgrade GCP.

## Version update: 2026-10-13 — backup restore, bundle upload and managed deployment

The last coordinated version bump is `27af6beb5`. This update covers the four
subsequent commits through `2ab3748cf` and the restore/upload and automatic
Kubernetes release-selection work included in this release.

| Packages | Version | Changes |
| --- | --- | --- |
| All five Studio Server packages | `1.25.0` → `1.26.0` | Adds automatic UI legacy-backup replacement with scoped deletion, durable recovery, validation/confirmation, drain, exact verification and supervised restarts. Adds bundle-folder/archive upload into a new project folder. Unifies local/external PostgreSQL/S3 launch modes and deployment-owned read-only Storage settings. Adds automatic immutable promoted-manifest selection for Kubernetes while preserving explicit pins and rollback safeguards. Includes edited-backup integrity approval, large-upload nginx/auth fixes, deployment ownership/recovery and bundle import hardening. API/Web/Shared/Bootstrap changed locally; Executor is a lockstep release companion. |
| App Executor | `2.11.0` → `2.12.0` | Adds host-managed restore admission/activity coordination so accepted editor runs drain before storage replacement; preserves standalone execution behavior and the existing migration lease path. |
| App | `2.26.0` → `2.26.1` | Desktop release companion for the updated source-bundled sidecar. Includes narrow retries for transient Apple ticket retrieval failures in the installer pipeline; no new desktop editor feature or package-local source changes. |
| Docs | `2.18.0` → `2.19.0` | Adds the user-facing legacy-backup restore, bundle upload, managed local/external storage and deployment guidance, including explicit modified-backup approval. |
| Core, Node, CLI, Evaluations | `2.19.0` (unchanged) | No changes since the last bump; the public npm lockstep family and CLI Docker fallback remain aligned. |

New host/server capabilities use minor increments; Desktop receives a patch
release rather than claiming a new editor feature. Studio Server's five private
workspaces remain lockstep, and Tauri/Cargo follows App. These private server
versions do not imply an in-place upgrade of retired filesystem/SQLite launch
modes: retain the documented export/restore transition and source keys. Helm
chart metadata, storage schema, dependencies and `workspace:` ranges are not
changed by this version update. No publication, deployment or Git push is implied.

## Version update — classifier observability, port warnings and runtime costs

This bump covers the nine commits after the previous coordinated bump,
`aab636029f042f014bd9dfb1d15945a2631ddea8`, through
`ad1c79eb4d1cd0accfbbc1e61b297642b0d1bffc`.

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.18.0` → `2.19.0` | Adds combined runtime `cost` and `{ llm, classifier, other }` `costBreakdown`, including nested graphs, delegated tools and managed background work. Adds classifier trace/presentation support; preserves failure reasons, opt-in request/response evidence and cancellation. Consolidates provider metadata, child construction and boundary planning; hardens OpenRouter options, cached-call accounting and web-app rendering. Node forwards the runtime metrics; CLI cost flags cover both fields. Evaluations has no package-local changes and is a required public npm companion. |
| App | `2.25.0` → `2.26.0` | Adds classifier response inspection and Run Activity discovery, persistent destination-port warnings and explanatory hover feedback. Refines connected ports, midpoints and graph-tree alignment. Consolidates execution display transitions while retaining active/inactive policies, retention and reference cleanup. |
| App Executor | `2.10.0` → `2.11.0` | Bundled-runtime companion for Core/Node's cost reporting, classifier evidence and execution hardening. No package-local source changes; the sidecar bundles those workspace sources. |
| All five Studio Server packages | `1.24.0` → `1.25.0` | Hosts the new editor inspection/port feedback. Consolidates editor bridge deadlines and settlement, typed workflow failures/commands, resource lifecycle and transport policy. Hardens filesystem root destinations, settings refresh, PostgreSQL cleanup, runtime-library observers and tunnel generation retention. API/Web changed locally; Shared/Executor/Bootstrap are lockstep release companions. |
| Docs | `2.17.0` → `2.18.0` | Documents classifier inspection/activity, failure diagnostics and runtime cost breakdowns, including CLI visibility and incomplete-pricing semantics. |

Compatible features justify minor increments; accompanying refactors and fixes
do not require a major release. Public npm packages and Studio Server retain
their separate lockstep families. Tauri/Cargo follows App and the CLI Docker
fallback follows the public npm family. Internal `workspace:` dependencies need
no lockfile resolution changes. Helm/schema/dependency versions are unchanged.
This changes release metadata, not package publication or deployment.

## Version update: 2026-10-11 — profiles, bundles, storage and execution ownership

The previous coordinated bump is `be437aad477b99b0d71f04d15687469146b1c904`
(2026-10-07). This release includes the 27 commits after that baseline through
`94f7fd5bc`, plus the current OpenRouter LLM implementation and collapsed-folder
selection highlight. The [post-version inventory](./studio-server/audits/2026-10-10-post-version-review.md)
documents the earlier feature groups and their correctness boundaries; later
ownership refactors are documented in the execution and Studio Server contracts.

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.17.0` → `2.18.0` | Adds Classifier Profile chains, durable host-supported suspension, Microsoft Decision through OpenRouter and Perplexity Decisions, and first-class OpenRouter LLM Chat/Profile support. Adds editable bundle execution/bindings and cross-project port continuity; hardens cancellation, streaming errors, tool/reasoning continuity, usage accounting and Node bundle execution. Refactors Core run/boundary state, Node execution configuration and Evaluation workspace/history commands without introducing cross-run mutable state sharing. CLI remains a required public npm companion. |
| App | `2.24.0` → `2.25.0` | Adds classifier profile authoring/extraction and matching suspension controls, OpenRouter LLM settings/catalog/credentials, desktop bundle opening across project tabs and Node execution, Chrome-style project-tab shortcuts, and external Subgraph navigation/port updates. Fixes hosted modal focus, recovery/selection races and execution error reporting; consolidates prepared editor runs and session ownership. |
| App Executor | `2.9.0` → `2.10.0` | Adds desktop Node bundle bindings/loading and preserves bundle identity through debugger/execution boundaries. Includes the updated Core/Node providers and execution lifecycle in the source-bundled sidecar. |
| All five Studio Server packages | `1.23.0` → `1.24.0` | Adds UI-driven SQLite-to-managed migration, guided duplicate-ID repair, OAuth sign-out, classifier suspension management and uniform bundle version selection. Optimizes SQL catalogs, recordings, saves/publications, Evaluation projections and parsed definitions; isolates SQLite operations and consolidates publication policy, storage ownership and execution sessions. Hardens schema recovery, artifact integrity/retention, transaction cleanup, TLS policy, cutover/drain fencing, launch progress and hosted editor behavior. Includes renamed download actions, target-graph navigation and the collapsed-folder selection highlight. API/Web/Shared/Executor/Bootstrap remain one release family. |
| Docs | `2.16.0` → `2.17.0` | Documents classifier profiles/providers, OpenRouter LLM capabilities, suspension, editable desktop bundles, project-tab navigation, hosted settings/migration and the refactored execution/storage ownership contracts. |

Compatible feature additions use minor increments; refactors and fixes accompany
them rather than requiring separate patch releases. Public npm packages and the
five Studio Server workspaces remain lockstep within their respective families.
Tauri/Cargo metadata follows App; the CLI Docker fallback follows the public npm
family. Helm metadata, storage schema versions and third-party dependency versions
are not package-release versions and are not changed by this bump. Internal
dependencies still use `workspace:` ranges, so the bump does not require a Yarn
lockfile refresh. Existing OpenRouter dependency/lockfile edits belong to that
feature, not this version update. Version changes do not publish packages or
deploy artifacts; publication and deployment remain separate release steps.

## Version update: 2026-10-07 — classifier providers, editor commands and server performance

The previous public-runtime/App Executor bump is `051b183b1`; App, Docs and
Studio Server were last bumped in `3481798d4`. This release accounts for the
changes since those respective baselines, through `50568e38b` and the current
classifier/provider and deployment-compatibility fixes.

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.16.0` → `2.17.0` | Adds Liquid and OpenAI classifier decision providers, multimodal classifier inputs/state, bounded preparation and diagnostics. Includes classifier credential/resource/response fixes, Object/interpolation hardening, and Node's patched MCP SDK dependency. CLI and Evaluations remain required public npm companions, not claims of package-local feature changes. |
| App | `2.23.0` → `2.24.0` | Adds classifier provider settings/editor support; preserves selected wire midpoints when copying, pasting and duplicating nodes; unifies clipboard commands and fixes image-editor and desktop draft-check behavior. |
| App Executor | `2.8.0` → `2.9.0` | Bundled-runtime companion for Core's new classifier providers and multimodal behavior. Its own source has not changed; rebuilding the source-bundled sidecar includes the new execution capabilities. |
| All five Studio Server packages | `1.22.0` → `1.23.0` | Adds asynchronous local-upgrade preparation and streamed bundle archives/progress; hardens scratch/job recovery and hosted editor refresh/clipboard behavior. Eliminates redundant filesystem project parsing and unbounded recording-deletion reads; validates managed reference identity across stale hints and invalidation retries. Shared/API/Web changes are coordinated; Bootstrap and Executor are release companions. |
| Docs | `2.15.0` → `2.16.0` | Documents classifier providers, multimodal state and failure/resource behavior, bundle execution, and asynchronous server upgrade/download behavior. |

Compatible feature additions use minor increments; the accompanying fixes do not
require separate patch releases or a breaking major bump. Desktop Tauri/Cargo
metadata follows App, the public npm family and Studio Server remain lockstep,
and the CLI Docker fallback follows the public npm version. Helm chart versions
and dependency versions are unchanged by this bump. Workspace dependency ranges
remain `workspace:`, so no Yarn lockfile refresh is required. This updates release
metadata only; publishing, deployment, and released-artifact builds remain separate
release steps.

## Version update: 2026-10-06 — settings, references and scheduled-run refinement

Changes since the latest package bump in `051b183b1`, including the current
settings, comparison, scheduled-run and dependency-download changes:

| Packages                        | Version              | Changes                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App                             | `2.22.0` → `2.23.0`  | Adds optional line wrapping and horizontal scrolling to node comparison diffs; fixes comparison-banner layering beneath node settings and simplifies comparison-modal state handling.                                                                                                                                                                                                       |
| All five Studio Server packages | `1.21.0` → `1.22.0`  | Adds authenticated direct incoming-project reference checks across filesystem, SQLite and managed storage, settings-integrated publication history and Danger zone, enabled-schedule counts and paginated history. Includes coordinated settings UI, queue-lifecycle, restart and request-acknowledgement hardening since the previous bump. Bootstrap and executor are release companions. |
| Docs                            | `2.14.0` → `2.15.0`  | Documents scheduled-run controls/history, project publication/history tabs, deletion impact and incoming-reference checks.                                                                                                                                                                                                                                                                  |
| Core, Node, CLI, Evaluations    | `2.16.0` (unchanged) | No package-local changes since `051b183b1`; the public npm release family remains aligned.                                                                                                                                                                                                                                                                                                  |
| App Executor                    | `2.8.0` (unchanged)  | No package-local changes since the latest bump.                                                                                                                                                                                                                                                                                                                                             |

Compatible feature additions use minor increments. Desktop Tauri/Cargo metadata
is synchronized to App. Studio Server remains lockstep; Helm chart versions and
the unchanged public npm/CLI Docker fallback are independent. Internal dependencies
use `workspace:` ranges, so no dependency lockfile changes are required. These
versions are release metadata only, not a package publication or deployment.

Studio Server's bundle preparation/download modal also adopts the shared modal
dimensions, typography, segmented version selector and fixed action footer.
Native resumable downloads and background export-job behavior are unchanged.

## Version update: 2026-10-06 — bundles and initial scheduled runs

Changes since the last release-family bump in `6f8e9e6c8`, through `a4fca0b91`
and the current uncommitted scheduled-runs implementation:

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.15.0` → `2.16.0` | Adds portable project-bundle contracts and the Node `loadProjectBundle` API, cross-project dependency/dataset resolution, LLM Chat and Classifier Evaluate failure controls, optional Temperature normalization, and classifier response handling improvements. CLI and Evaluations remain required public npm companions. |
| App | `2.21.0` → `2.22.0` | Adds matching failure-control editors, ownership-safe node settings, project/tab activation and browser recovery hardening, numeric editing fixes, and improved workflow selection. |
| App Executor | `2.7.0` → `2.8.0` | Adds hosted migration admission/drain leases, coordinated startup readiness, child-recording opt-in and host reference-loader wiring; fixes Code runtime-package cache replacement. |
| Docs | `2.13.0` → `2.14.0` | Documents local bundle execution, failure controls, project/recovery behavior, recordings/sub-runs, local SQLite upgrades and scheduled runs. |
| All five Studio Server packages | `1.20.0` → `1.21.0` | Adds dependency-aware downloads, guided browser backup/SQLite migration and automatic fresh SQLite setup, tunnel-friendly bundled development, recording hierarchy/filter improvements, and durable scheduled runs. API, web, bootstrap, executor and shared retain one product version. |

These are minor increments for compatible features, not major API replacements.
Desktop Tauri/Cargo metadata and the CLI Docker fallback are synchronized.
Helm chart metadata is unchanged; its schema compatibility requirement remains
independent of workspace package versions. No dependency or Yarn lockfile update
is needed because internal dependencies use `workspace:` ranges. This records
release metadata only: it does not publish packages or claim that the outstanding
scheduled-run timeout, capacity-queue and active-history gaps are resolved.

## Version update: 2026-09-20

Changes since `386d4ba32`, through `11a56331f`:

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.14.0` → `2.15.0` | Adds first-party Classifier Question/Evaluate nodes, Jev evaluation, project migration, and Node/remote-debugger migration coverage. Node, CLI, and Evaluations are required public npm companions. |
| App | `2.20.0` → `2.21.0` | Adds classifier authoring, credential settings, LLM-aligned node cards, and the corresponding editor and focus-restoration fixes. |
| Docs | `2.12.0` → `2.13.0` | Adds the Classifier node references and documents credentials, diagnostic outputs, and Jev usage pricing. |
| All five Studio Server packages | `1.19.0` → `1.20.0` | Adds hosted classifier migration, credential resolution, browser coverage, and dashboard readiness fixes. API, bootstrap, executor, and shared are lockstep companions. |
| App Executor | `2.7.0` (unchanged) | No package-local changes since the previous version update. |

Minor releases cover the new classifier feature and the corresponding desktop and hosted editor behavior. Desktop Tauri/Cargo metadata and the CLI Docker fallback are synchronized. Public npm and Studio Server lockstep policies remain in force; Helm chart versions are independent. No dependency or Yarn lockfile update is required.

## Version update: 2026-09-19

Changes since `d6937e469`, through `cb6c01b5e`:

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.13.0` → `2.14.0` | Core adds automatic Code object-field outputs with rename-aware connection recovery, interpolated Match case values, dynamic Passthrough labels, and hardened live Watch streaming across nested Subgraphs. Node, CLI, and Evaluations are required public npm companions. |
| App | `2.19.0` → `2.20.0` | Adds the corresponding editor surfaces plus refreshed output paging, focused-sidebar shortcuts, wrapped tree labels, and Apple Silicon sidecar support. |
| Docs | `2.11.0` → `2.12.0` | Documents the new Code, Match case, Passthrough, and streamed-Watch behavior. |
| All five Studio Server packages | `1.18.0` → `1.19.0` | The dashboard and editor bridge add the matching hosted editor behavior and browser coverage. API, bootstrap, and executor are required Studio Server companions. |
| App Executor | `2.6.0` → `2.7.0` | Builds target-specific native sidecars for Apple Silicon and Intel macOS, and verifies their packaged startup contract. |

Minor releases cover the new graph-authoring, streaming, and desktop-platform
capabilities. Desktop Tauri/Cargo metadata and the CLI Docker fallback are
synchronized. Public npm and Studio Server lockstep policies remain in force;
Helm chart versions are independent. No dependency or Yarn lockfile update is
required.

## Version update: 2026-09-18

Changes since `fe0356154`, through `983c02d41`:

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.12.0` → `2.13.0` | Core adds Project Name, optional empty-prompt filtering, corrected Match case output labels, and live streamed inputs through nested Subgraphs with bounded Watch history and hardened lifecycle handling. Node, CLI, and Evaluations have no package-local changes; they are required public npm companions. |
| App | `2.18.0` → `2.19.0` | Adds Project Name presentation and empty-prompt filtering summaries, restores saved graph viewports, completes the searchable inline Subgraph selector, and shows streaming arrows through nested graph boundaries. |
| Docs | `2.10.0` → `2.11.0` | Documents Project Name, empty-prompt filtering, Match case labels, and streaming through Subgraph inputs with final-only boundaries and bounded history. |
| All five Studio Server packages | `1.17.0` → `1.18.0` | Web fixes project reopening/focus for viewport restoration and adds browser coverage for the editor and node features above. API, bootstrap, executor, and shared have no package-local changes; they are required Studio Server companions. |
| App Executor | `2.6.0` (unchanged) | No package-local changes. |

Minor releases cover the new node and streaming capabilities. Desktop Tauri/Cargo
metadata and the CLI Docker fallback are synchronized. Public npm and Studio
Server lockstep policies remain in force; Helm chart versions are independent.
The migration-ledger repair is deployment tooling, not a separately versioned
package. No dependency or Yarn lockfile update is required.

## Version update: 2026-09-17

Changes since `437c8ba53`, through the current version bump:

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.11.0` → `2.12.0` | Adds the new `Coalesce` and `Match case` built-in nodes while retaining their renamed legacy counterparts. Node, CLI, and Evaluations are required public npm companions. |
| App | `2.17.0` → `2.18.0` | Adds Match case editing and summaries, graph-tree filtering and folder controls, improved project/sidebar keyboard navigation, and richer Compare-mode deleted-node inspection. |
| Docs | `2.9.0` → `2.10.0` | Documents the new and legacy node variants, matching modes, and updated user guidance. |
| All five Studio Server packages | `1.16.0` → `1.17.0` | Adds the published-items catalog, settings-integrated runtime libraries, project-tree improvements, and the API/shared contracts that provide publication freshness. Bootstrap and executor are lockstep companions. |
| App Executor | `2.6.0` (unchanged) | No package-local changes. |

Minor releases cover the new workflow-routing and coalescing capabilities and
the Studio Server dashboard/editor features. Tauri/Cargo metadata and the CLI
Docker fallback are synchronized. Public npm and Studio Server lockstep policies
remain in force. No dependency or Yarn lockfile update is required; Helm chart
versions are independent.

## Version update: 2026-09-16

Changes since `77cb30dbc`, through `a317cbab7`:

| Packages | Version | Changes |
| --- | --- | --- |
| Core, Node, CLI, Evaluations | `2.10.0` → `2.11.0` | HTTP failure metadata and per-response retry headers; conditional final-response hint; Get Global editor and Regex Match preview. Node, CLI, and Evaluations are required public npm companions. |
| App | `2.16.0` → `2.17.0` | Searchable Get Global Variable ID and keyboard fixes; readable deleted-node previews, reference wires/ports, and read-only Compare inspection; styled Regex Match trigger summary. |
| Docs | `2.8.0` → `2.9.0` | Deployment page, Variables guide/tutorial, refreshed setup screenshots and global-node references, homepage presentation improvements. |
| All five Studio Server packages | `1.15.0` → `1.16.0` | Shared editor improvements, Web test registration/browser coverage, and API bridge/deployment contract tests. Bootstrap, executor, and shared have companion bumps only. |
| App Executor | `2.6.0` (unchanged) | No package-local changes. |

Minor releases cover the expanded diagnostics, editor inspection, and documentation.
Deployment scripts also gain bounded, checksum-verified Helm download retries;
deployment examples are refreshed. These scripts have no separate version.
Retry-enabled HTTP Call consumers of `Headers` must now handle `object[]`;
non-retry calls retain `object`. Tauri/Cargo and the CLI Docker fallback are
synchronized. Public npm and Studio Server lockstep policies remain in force.
No dependency or Yarn lockfile update is required; Helm chart versions are independent.

## Previous version update: 2026-09-15

The changes below cover `d0e6c97a3` (the previous version update) through
`eee1e0a29`. Core, App, Docs, and Studio Server Web/Shared changed in this
interval. These are minor releases for the new graph-debugging and cross-project
graph-copy capabilities and the Studio Server editor improvements. The four public
npm packages and five private Studio Server packages retain their required
lockstep versions; companion bumps are release coordination, not claims of
package-local implementation changes. See the [publishing version policy](./BUILD-AND-CI.md#versioning-policy)
and [Studio Server versioning](./studio-server/development.md#versioning).

| Workspace | Version | Changes since its previous bump |
| --- | --- | --- |
| `core` | `2.9.0` → `2.10.0` | Adds the public `Graph Call Path` Debug node and graph-call lineage to execution context. Real subgraph calls append a name; internal async/streaming branches retain the same path. |
| `node` | `2.9.0` → `2.10.0` | No package-local changes; required public npm companion for Core's new execution contract. |
| `cli` | `2.9.0` → `2.10.0` | No package-local changes; required public npm companion. The CLI Docker fallback follows the family version. |
| `evaluations` | `2.9.0` → `2.10.0` | No package-local changes; required public npm companion for Core. |
| `app` | `2.15.0` → `2.16.0` | Adds Graph Call Path to the Debug category with the remote-debugger icon; adds graph/folder Copy and folder/root Paste across open projects, preserving unsaved source graph changes and remapping only copied graph references. Modifier-click toggles all graph folders on Windows/macOS, and evaluation dataset-case bulk toggle also accepts Cmd on macOS. |
| `app-executor` | `2.6.0` (unchanged) | No package-local changes since the previous version update. |
| `docs` | `2.7.0` → `2.8.0` | Adds the linked Graph Call Path node reference, including current-graph-name and full call-path examples. |
| `studio-server-api` | `1.14.0` → `1.15.0` | No package-local production changes; async-response duration regressions were clarified. Required Studio Server companion release. |
| `studio-server-web` | `1.14.0` → `1.15.0` | Prevents stale project-tree responses from inventing concurrent-edit conflicts after a local Save; conflict snapshots and resolution identities keep notices accurate through reload/Keep mine races. Adds browser coverage for graph-copy Save/reopen, modifier-click, and Graph Call Path. |
| `studio-server-bootstrap` | `1.14.0` → `1.15.0` | No package-local changes; required Studio Server companion release. |
| `studio-server-executor` | `1.14.0` → `1.15.0` | No package-local changes; required Studio Server companion release. |
| `studio-server-shared` | `1.14.0` → `1.15.0` | Extends the dashboard/editor bridge contracts for fresh project-tree reconciliation and authoritative conflict snapshots. |

The root workspace has no version. Tauri/Cargo metadata follows App; Helm chart
versions remain independent. No package dependency or lockfile update is needed
for this version-only change.

## Build Order

The root `yarn build` script currently builds packages in this order:

1. `@valerypopoff/rivet2-core`
2. `@valerypopoff/rivet2-node`
3. `@valerypopoff/rivet-app-executor`
4. `@valerypopoff/rivet2-evaluations`
5. `@valerypopoff/rivet-app`
6. `@valerypopoff/rivet2-cli`

That order is encoded directly in the root `package.json` and reflects actual runtime dependencies.

This is the shared Rivet build set, not all workspaces. `build:all` is its alias.
`yarn studio-server:build` first builds Core, Node, Evaluations, and app-executor,
then the five private Studio Server workspaces. The docs site has its own build.
See [Refactor Baseline](./REFACTOR-BASELINE.md) for complete verification coverage.

Hosted wrappers should prefer the narrower root build targets when they do not
need the full desktop/app/CLI surface:

- `yarn build:runtime`: core + node for API endpoint runtime images.
- `yarn build:hosted-web-deps`: core + Evaluations for hosted web/editor images.
- `yarn build:executor-runtime`: core + node + app-executor artifacts.
- `yarn build:npm-public`: core + node + Evaluations + CLI for npm publishing.

Those targets are implemented by
[`scripts/build-wrapper-target.mjs`](../scripts/build-wrapper-target.mjs) so
downstream wrappers do not need to duplicate workspace build order.

## `@valerypopoff/rivet2-core` (`packages/core/`)

### Role

Shared runtime foundation for the entire repo.

### Package metadata

- Version: `2.30.0`
- Main: `dist/cjs/bundle.cjs`
- Module: `dist/esm/index.js`
- Types: `dist/types/index.d.ts`

### What it contains

- graph/project/node/data types
- `GraphProcessor` and extracted helpers (`NodeExecutionPlanner`, `NodeExclusionPolicy`, `SubprocessorBridge`, `SplitRunProcessor`)
- built-in nodes
- built-in plugins
- `RegistryAssembly` - centralized registry creation and plugin assembly
- project-level library-node types and `NodePrefabResolver`, which let graph-local `nodePrefabInstance` nodes execute as their project-level source nodes while keeping instance ids and placement
- project-level minimal web app types (`Project.uiGraphs`, `UiGraph`, immutable boundary reconciliation, and binding preflight diagnostics) used by the app preview and Node web-app handler
- serialization with shared V3/V4 helpers (`serializationHelpers.ts`)
- recording/playback support
- runtime integration contracts
- Vercel AI SDK provider adapters used by the user-facing `LLM Chat` node, including the Chat Completions-compatible and OpenAI Responses adapters selected by Custom provider mode
- `emitDetached` - explicit fire-and-forget event emission helper
- `pQueueCompat` - CJS/ESM interop for p-queue
- shared runtime settings normalization through `resolveProcessSettings(...)`
- public execution helpers and streaming APIs
- project comparison helpers such as `compareProjects(...)`, `getProjectConnectionComparisonKey(...)`, and `getProjectNodeFieldComparisons(...)`, which compare two project snapshots without mutating either side and expose stable graph/node/connection diagnostics for app and wrapper UIs. The public import surface and public comparison types stay at [`packages/core/src/utils/projectComparison.ts`](../packages/core/src/utils/projectComparison.ts); consumers should not import the focused internal helpers under [`packages/core/src/utils/projectComparison/`](../packages/core/src/utils/projectComparison/) directly. Those internal helpers own graph, node, connection, field-path, library-node, and summary policy. Node field comparisons recurse into nested node config, including `data`, so compare UIs can show only changed attributes instead of whole settings objects. Library-node additions/removals/changes are compared at the project level; linked nodes are not double-counted as changed merely because their source changed. Comment nodes are ignored entirely, including connections attached to comments, because they are canvas annotations rather than graph behavior. Node placement and z-order fields (`visualData.x`, `visualData.y`, and `visualData.zIndex`) are ignored for changed-node detection because they are canvas layout state, while visual size and color remain comparable node appearance fields. Subgraph per-instance port order fields (`data.inputPortOrder` and `data.outputPortOrder`) are also ignored because they only change the canvas order of existing ports, not the subgraph target or dataflow ids.
  Minimal web app additions/removals/changes are compared as project-level UI graph changes; they do not create graph-level overlays because UI graphs are not workflow canvases.

### Important downstream consumers

- app
- node
- app-executor
- evaluations

## `@valerypopoff/rivet2-node` (`packages/node/`)

### Role

Node runtime wrapper around core.

### Package metadata

- Version: `2.30.0`
- Main: `dist/cjs/bundle.cjs`
- Module: `dist/esm/index.js`
- Types: `dist/types/index.d.ts`

### Main exports

From `src/index.ts` and related files:

- re-exports of all core exports
- Node native API types and helpers
- `loadProjectFromFile(...)`
- `loadProjectAndAttachedDataFromFile(...)`
- `runGraphInFile(...)`
- `runGraph(...)`
- `createProcessor(...)`
- `createGraphRunner(...)`
- `createRivetWebAppHandler(...)`
- debugger server APIs
- dataset/debugger/project-reference helpers

### Architectural role

This package is the shared Node runtime used by:

- external consumers
- the CLI
- parts of the app-executor stack

It is not just a convenience wrapper. It sets Node-default providers, debugger integration, env-based LLM/plugin config fallback, and Node-specific reference loading. When callers use the default Node registry, project-declared built-in plugins are registered before processor construction so their nodes, provider integrations, and declared string/secret environment fallbacks are available in headless graph and web-app runs; an explicitly supplied registry remains host-owned and is not augmented. Runtime settings still flow through core's shared `resolveProcessSettings(...)` helper instead of being rebuilt independently in the Node package. When callers omit shared LLM credentials, the Node package fills `openAiApiKey`/legacy `openAiKey` from `OPENAI_API_KEY`, `anthropicApiKey` from `ANTHROPIC_API_KEY`, `googleApiKey` from `GOOGLE_GENERATIVE_AI_API_KEY`, and shared `customAiApiKey` from the canonical `CUSTOM_PROVIDER_API_KEY` env var before falling back to legacy `CUSTOM_AI_API_KEY`; named custom-provider keys should be passed explicitly as top-level run options whose names match each node's `Alternative programmatic key name`, while plugin-declared env values continue to populate `pluginEnv`. Supplying `pluginEnv` explicitly replaces that automatic plugin-environment extraction rather than merging with `process.env`.

Hosted runtimes may pass `executionEnvironment` to `createProcessor(...)` or
`createGraphRunner(...)`. It is a scoped per-run overlay: Node merges it over
the real process environment for named provider credential fallback and gives
Code nodes that enable `Allow "process"` a scoped `process.env` view, without
mutating global `process.env`. `pluginEnv` remains deliberately narrower: it
contains only plugin values declared through installed plugin configuration and
the host's explicit overlay, never a wholesale copy of the physical process
environment. A named Node credential may still use its established direct
`process.env[requestedName]` fallback; that lookup does not make unrelated
environment variables visible through project runtime settings. App-executor hosts pass
the same option through `createProcessorOptions`; uploaded executor settings
cannot override it. This is the supported seam for server-owned live credential
rotation and other host-managed environment values.
It also supplies a default tokenizer for Node-side runs when the caller does not provide one explicitly.

The default Node MCP provider deliberately uses short-lived clients. Every tool or
prompt operation creates, connects, and closes one client through a shared
`try/finally` lifecycle. HTTP connections try Streamable HTTP first and use a fresh
client for SSE fallback; failed connection attempts are closed before fallback.
Stdio server `env` values are merged over the MCP SDK's safe inherited environment
so configured secrets work without dropping essentials such as `PATH`. MCP server
configuration and request payloads are never logged by this adapter.

Workspace dependency policy is enforced by `yarn security:audit`. Direct runtime
HTTP, MCP, WebSocket, YAML, JSONPath, Vite/Rollup, and cloud-provider dependencies
stay on patched compatible releases; reviewed residual high findings require
expiring entries in `security/dependency-audit-exceptions.json`, and unused
entries fail the audit so they must be removed rather than carried forward. A runtime
exception is permitted only when its exact, non-vulnerable API boundary is
documented and no compatible upstream fix exists. Cargo dependencies are
independently checked by RustSec; temporary advisory ignores must also match the
expiring `security/rust-audit-exceptions.json` policy. The desktop Tauri feature list is method-scoped for file,
dialog, HTTP, and window APIs; Tauri v1's all-or-nothing path and global-shortcut
features remain because the app uses those APIs.

`createRivetWebAppHandler(...)` is the minimal HTTP web-app serving seam. It takes a loaded `Project`, selects one `Project.uiGraphs` entry, serves a small declarative renderer, and exposes a Fetch-style action endpoint that runs ordinary same-project graphs through `createProcessor(...)`. Wrappers can also use `renderRivetWebAppHtml(...)` and `runRivetWebAppAction(...)` directly when they need Express-owned timing, recording metadata, debug headers, or error envelopes. `prepareRivetWebAppAction(...)` is the shared one-shot preparation boundary used by long-running transports: it validates and maps the action, resolves processor options, and returns the actual processor plus `run()` so a host can attach progress/recording listeners without reimplementing action semantics. `createProcessorOptions` can be static for simple hosts or a request-scoped resolver that receives the `Request`, UI graph, Button or Chat component, current action-scoped UI state, mapped action input, and optional revision key; the selected component graph always overrides any supplied `graph` value. Resolver-provided `inputs` and `context` win, otherwise Rivet uses the component's UI mappings and `resolveContext(request)`. Raw UI state values are converted into Rivet Data Values consistently in desktop preview and Node-hosted actions. Chat maps the current turn to `string`, only preceding user/assistant turns to native `chat-message[]`, and optional explicitly mapped page data to additional graph inputs, so wrapper integrations do not need a separate chat protocol. Action lifecycle hooks are observability-only and are not an auth or route-policy seam.

Web-app graph actions set `returnWhenGraphOutputsReady` on their processors. If
foreground scheduling has produced the graph outputs while managed Start Async
Branch or no-Stop Watch Streaming Output work is still pending, the action
returns those outputs immediately and the Chat/Button interaction settles. A
Watch that has a Stop Watching Streaming Output boundary is foreground work
instead: its selected value can still feed normal graph outputs, so the action
waits for that rejoin rather than returning an incomplete response. The processor remains Running and retains its
run-scoped resources until `waitForRunCompletion()` observes the async drain and
terminal lifecycle. Internal/remote Node execution forwards a distinct
`graphOutputsReady` event so the editor result waiter can settle without treating
the run as finished; `graphFinish` and `done` remain terminal. Late async failures
are observable processor errors but cannot replace an action response already sent.

The reserved External Call function `setWebAppStatus` is installed by core on every
`GraphProcessor`, including ordinary editor runs and nested graphs. Calling it with
a graph value emits normal `GraphProgress`; the shared normalizer caps the visible
message before it crosses an executor or web-app transport. Web-app action
processors use that progress as the current action status, which is cleared at any
terminal outcome. WebSocket-hosted pages can display it while the graph runs, while
HTTP actions cannot stream an intermediate update. Web-app handlers reserve the
name after applying host options, so hosts should not replace it for web-app actions;
other external functions are preserved. No transport-specific run marker is needed.

[`StoredValueStore.ts`](../packages/core/src/model/StoredValueStore.ts) owns the
portable JSON contract, root-run read-through/write-through controller, same-key
serialization, in-run Wait behavior, and snapshot backing-store adapter used by
`Set Stored Value` / `Get Stored Value`. Every top-level processor run creates a
fresh controller; subprocessors and delegated tool graphs inherit it. Ordinary
editor and headless runs therefore behave like run-local globals unless the host
passes `storedValueStore`.

Web-app actions use the app-scoped browser snapshot as the backing store by default,
while [`UiGraphBrowserRuntime.ts`](../packages/core/src/model/UiGraphBrowserRuntime.ts)
owns the `localStorage` key derived from origin, normalized pathname, and UI graph
ID. Successful HTTP responses or WebSocket completion events return a
`storagePatch`; failed browser-backed actions return no patch. A host-backed store
writes when a `Set Stored Value` node succeeds, so hosts that need action-wide
transactions or rollback must provide that behavior themselves. Generated and React
renderers suppress older late completions from overwriting newer same-key writes and
merge disjoint keys. Detached preview keeps parent-window storage ownership.
Because a browser snapshot patch travels with the foreground action result, a
browser-backed Set Stored Value that runs only after early output publication is not
included in that response. Persistent writes in an async branch therefore require a
host callback-backed store; browser-backed persistence should remain on the
foreground path.

Core and Node run options, `runRivetWebAppAction(...)`, handler options, and
WebSocket sessions accept `storedValueStore`. A request-scoped store from
`createProcessorOptions(context)` wins over a static handler/session store; either
wins over browser storage and produces an empty browser patch. Hosts own persistence
tenancy and cross-request concurrency. The former `getWebAppStorage` and
`setWebAppStorage` External Calls were removed intentionally.

For long-running hosted actions, `renderRivetWebAppHtml(...)` accepts
`actionTransport: { type: 'websocket', socketPath }`, and
`createRivetWebAppWebSocketGateway(...)` owns the versioned
start/accepted/progress/completed/failed/cancelled/interrupted protocol. Runtime
validation rejects blank or malformed HTTP/WebSocket paths even for JavaScript
callers. The browser waits for the post-handshake `server.ready`, reconnects with
`runId` plus its last event sequence, and never falls back to HTTP where it could
duplicate graph side effects. Repeated request IDs are idempotent per `ownerScope`,
and replay-subscribe-catch-up attachment closes the terminal-event race.

The session's awaited `onProcessorPrepared(...)` hook exposes the processor, action
context, request ID, and run ID before execution so wrappers can attach
`ExecutionRecorder` and other processor observers. Hook failures are private
`onError` events and public `action_unavailable` failures.

The bounded `createInMemoryRivetWebAppRunStore(...)` and
`createInMemoryRivetWebAppRunCoordinator(...)` are local references. Production
multi-replica wrappers should pair a database-backed `RivetWebAppRunStore` with a
message-bus-backed `RivetWebAppRunCoordinator`. The coordinator forwards persisted
events and cancellation to/from the live owner, so reconnects do not require sticky
routing. Store-owned leases fence event writes, renew only active run IDs, and let any
replacement worker atomically mark expired owners interrupted. `hostId` identifies
the current routing destination and need not survive a Deployment pod replacement;
the internal `leaseId` distinguishes process incarnations. Store lease expiry must
use the database clock, avoiding cross-pod clock skew. HTTP remains supported. Auth,
upgrade/origin policy, adapter implementation, durable retention, global quotas, and
deployment draining remain wrapper-owned.

Optional `revisionKey` is embedded in the served HTML and echoed by action calls so wrappers can detect stale page/action mismatches; Rivet treats it as an opaque consistency token, not as authorization. Revision mismatches fail as `409` with `code: "revision_mismatch"`, and the embedded client renders a blocking reload dialog instead of an inline action error so users explicitly refresh stale published/latest pages before continuing. Action requests are JSON-only and require object-shaped UI state; malformed JSON, non-object request bodies, non-object state, and revision mismatches fail with `RivetWebAppActionHttpError` statuses and optional codes so lower-level wrapper adapters can preserve clear HTTP responses. Action state patches use the shared UI graph mappers: ordered `inputMappings` send several web-app data keys to several Graph Input IDs, ordered `outputs` can save several graph outputs back to several web-app data keys, no `outputKey` stores the full graph output map, and `outputKey` stores `outputs[outputKey].value` so wrappers and desktop preview agree on how to display Graph Output node values. Legacy `inputs` plus `outputKey` / `outputStateKey` are still accepted for old saved web apps.

Hosted HTML has two explicit asset modes. `inline` remains the self-contained default and combines the document reset, GitHub Markdown baseline, renderer CSS, Marked, DOMPurify, and the generated client into the page. `external` references the same payload through content-addressed filenames from [`webAppAssets.ts`](../packages/node/src/webAppAssets.ts). The reference handler reserves `/_rivet/assets` below its configured `basePath` and serves those files with immutable one-year caching, strong ETags, MIME types, `nosniff`, and Subresource Integrity metadata. Lower-level wrappers can call `getRivetWebAppAssetManifest()`, serve each manifest entry from a wrapper- or CDN-owned route with the supplied response metadata, and pass that route as `assetBasePath` to `renderRivetWebAppHtml(...)`. Cross-origin asset hosts must allow anonymous CORS because external tags use both SRI and `crossorigin="anonymous"`.

The bootstrap config is serialized into a non-executable HTML data attribute, so external mode needs no inline bootstrap script and can run under a same-origin `script-src 'self'; style-src 'self'` policy. `renderRivetWebAppHtml(...)` accepts `cspNonce` for inline style/script tags, while `createRivetWebAppHandler(...)` accepts request-scoped `resolveCspNonce`. Rivet only attaches the nonce; the wrapper remains responsible for generating a cryptographically random per-response value and emitting the matching `Content-Security-Policy` header. A nonce is useful for self-contained inline pages or `strict-dynamic` policies; external same-origin assets generally need no nonce.

Markdown components and Markdown output mode use the same `marked` engine version and GitHub Markdown CSS baseline as the app preview, but web apps configure the renderer to escape raw HTML tokens so project content cannot inject arbitrary HTML or scripts. Hosted HTML and the desktop preview share the same `.rivet-web-app-root` / `.rivet-web-app-surface` DOM shell; Node-hosted pages add only the exported document reset needed to remove browser body margins and fill the viewport. The shared renderer CSS owns web-app Markdown-body neutralization, including transparent Markdown backgrounds and inherited typography, and also owns the stale-revision reload modal surface so hosted pages do not depend on app-global `index.css` overrides or wrapper CSS. It also owns the web-app root font size, button radius, Markdown code/pre selectors, and preformatted output typography: hosted and preview surfaces use the same 15px and 6px defaults, wrappers can override them with `--rivet-web-app-host-font-size` / `--rivet-web-app-host-button-radius`, and output `<pre>` content uses an explicit monospace stack so it does not drift to browser defaults. Web-app input and textarea controls carry the app-global `inputarea` escape class in both renderers so Rivet's editor-wide form-control reset cannot affect preview-only controls. This keeps text, markdown, input, textarea, button, output card, and revision-stale modal styling synchronized without duplicating CSS in the app and node packages. The Node serving API deliberately does not own authentication, domains, tenancy, deployment routing, CSP headers, or wrapper-specific request adapters; wrappers should adapt its `{ handleRequest(request) }` shape or its lower-level helpers to Express, Fastify, custom HTTP servers, or VM routing.

When the renderer is embedded in the desktop app, its Button styling inherits the app action-bar variables: 32px height, shared UI radius, squircle corners, success/hover colors, and matching scaled running indicator. Its Dropdown component uses the same Atlaskit Select implementation as Rivet settings and node editors, including its native search, menu placement, hover/focus, and keyboard behavior. The framework-free hosted client mirrors the shared form-control tokens and menu semantics for standalone pages. Standalone hosted pages use the renderer's documented fallback values unless the host supplies overrides.

Core owns workflow-bound component consistency through `reconcileProjectUiGraphBindings(...)`, `validateUiGraphActionBindings(...)`, and `validateProjectUiGraphActionBindings(...)`. The app invokes reconciliation when a changed workflow boundary is committed into project state; mounting the builder does not rewrite mappings. Hosts can run project preflight before publishing without mutating their loaded revision. Node action execution rejects stale or ambiguous Button mappings with `invalid_button_bindings` and invalid Chat roles with `invalid_chat_bindings`.

Chat pins retain both the pinned assistant-response index and, when available, the index of the preceding user message. Selecting a pin deliberately reveals that user message at the top of the Chat history, so long assistant responses cannot hide the question that supplied its context. Chat draft, messages, and pin indexes are browser-local state keyed by the app origin, normalized path, and UI graph id. `UiGraphBrowserRuntime.ts` validates that persisted subset through the existing Chat helpers, tolerates unavailable/corrupt storage, and deliberately excludes all ordinary page state and action data. Renderers write only when Chat-owned state references change, so action progress and unrelated input edits do not repeatedly serialize a large history. Reset restores the current Chat subset after resetting the ordinary app state; the always-visible **New chat** header control and the Chat options menu's equivalent **Flush chat history** action must share the same flush-state patch, clearing only messages and pins while retaining an unsent draft. A message's context menu uses the shared removal patch: it removes the selected user or assistant message, unpins a removed response, and shifts every later pinned-response index. Assistant-message menus also expose a transient reading view and, when the component explicitly enables response inspection, a metadata-only response inspector. Traces are stored separately, scoped by app/UI graph/Chat component, bounded to the newest 100, and never projected into conversation history. Both renderers pass reading-view content through the existing sanitized Markdown path, enhance JSON blocks through the shared browser helper, focus the close control, and keep the table-friendly dialog out of persisted Chat state. The overflow menu stays independent from the pins panel, while search and pins remain mutually exclusive history views; both renderers remove the pins panel in the same render when its last pin is removed. The pin control stays visible on pointer hover or keyboard focus; a mouse click does not retain a focus-only pin affordance after unpinning. The shared browser reveal helper remains centered by default for Chat search results. The hosted direct-DOM renderer replaces its root on presentation updates, so it records each Chat viewport's scroll position and restores it for pin/menu changes; it follows the end only when messages, action-running state, or the active search target changes.

[`UiGraphRuntimeModel.ts`](../packages/core/src/model/UiGraphRuntimeModel.ts) is the shared semantic owner for web-app component labels, input values, output formatting, JSON download eligibility and filenames, image-source validation/normalization, action state patches, and validated Chat pin exchanges. Chat pins use a reserved session-state key containing assistant-message indexes; stale, duplicate, non-assistant, and out-of-range entries are ignored, and the action-state resolver never includes pins unless a host deliberately maps that private key. Pin-menu entries reuse the sanitized Markdown path but line-clamp it in the shared renderer CSS, so desktop and hosted views present compact two-column prompt/response excerpts with a full-width hover treatment and a separator only between entries. Image mode accepts intended URL forms plus recognized raster base64, rejects arbitrary URI schemes and non-image base64, and keeps the original state string as the Copy value. [`RivetWebAppRenderer.tsx`](../packages/app/src/components/rivetWebApps/RivetWebAppRenderer.tsx) consumes that model through React; the hosted path uses the direct-DOM adapter in [`webAppClientRenderer.ts`](../packages/node/src/webAppClientRenderer.ts), transports in [`webAppClientTransport.ts`](../packages/node/src/webAppClientTransport.ts), and focused DOM lifecycle helpers in [`webAppClientDom.ts`](../packages/node/src/webAppClientDom.ts). Its one approved `innerHTML` assignment receives only the escaped-Marked, DOMPurify-allowlisted result, so new raw HTML insertion points must not be added beside it. Browser clipboard fallback, downloads, and rendered-chat search highlighting/centered message reveal are shared through [`UiGraphBrowserRuntime.ts`](../packages/core/src/model/UiGraphBrowserRuntime.ts); the shared CSS keeps ordinary matches bright and the active match brighter, while an unfiltered Chat history explicitly occupies its fill-height grid row so short conversations remain bottom-anchored. Cross-package client code imports this contract through the narrow `@valerypopoff/rivet2-core/web-app-runtime` package entrypoint, not through `packages/core/src`; the package emits dedicated ESM and CommonJS artifacts for that subpath. [`build-web-app-client.cjs`](../packages/node/scripts/build-web-app-client.cjs) aliases the public entrypoint to [`webAppRuntime.ts`](../packages/core/src/webAppRuntime.ts) while generating, so the checked-in browser artifact is built from current source even before package output exists. The generator is a true CommonJS launcher so esbuild stays on Yarn PnP's synchronous CJS resolution path under Node 22 Linux. The 13-line `webAppClient.ts` bootstrap and its renderer/transport helpers are generated into one browser artifact and injected by [`webAppHandler.ts`](../packages/node/src/webAppHandler.ts); do not restore a handwritten `String.raw` browser program. The Node build and root style check both verify that the checked-in generated client is fresh. Hosted deployments remain responsible for `img-src` CSP policy when image outputs use remote, `data:`, or `blob:` sources.

Node web-app gateway internals are split by lifecycle rather than by protocol message: the public facade stays in `webAppSocketGateway.ts`, ordered persistence and terminal callbacks live in `webAppRunJournal.ts`, active scope ownership in `webAppActiveRuns.ts`, lease recovery in `webAppLeaseManager.ts`, remote reconnect subscriptions in `webAppRemoteRunSubscriptions.ts`, handshake/dispatch in `webAppSocketSession.ts`, and the local bounded store in `webAppRunStore.ts`. Node web-app tests reuse typed project/action fixtures from `test/webAppFixtures.ts` and the real socket server/message harness from `test/webAppTestHarness.ts`; unusual coordinator, persistence, timing, and failure behavior remains explicit in each scenario. The same shared renderer stylesheet owns web-app scrollbars and Chat composer controls: it inherits Rivet's existing scrollbar tokens in the builder and uses matching dark fallbacks in detached/hosted contexts, so wrapper CSS must not restyle them. The hosted document shell gives `#app` a real height, ensuring the web-app root, not the browser page, owns overflow too.

The runtime model exports `createUiGraphInteractionController(...)` as the shared mutable interaction owner for React preview and the generated hosted client. It wraps the lower-level `createUiGraphActionExecutionController(...)` and owns local state, per-component loading, progress and errors, abort controllers, graph replacement cleanup, and stale-patch protection. Renderers subscribe to the interaction controller and must not keep parallel pending-action maps or call the lower-level execution controller directly. Direct form edits supersede older action writes to the same key, while distinct Button or Chat components may run independently. The desktop editor preview passes `preserveActionsOnUnmount` because graph navigation only removes its React surface temporarily: its project/UI-graph session keeps the action and result until explicit cancellation, UI-graph deletion, project close, or page unload. Detached previews retain the default abort-on-unmount behavior. The direct-DOM hosted renderer preserves the focused text control, selection, and control scroll position across action/progress renders. Hosted HTTP actions abort outstanding fetches on page unload; hosted WebSocket actions detach so the server run can continue across navigation, while explicit Abort still requests cancellation. `runRivetWebAppAction(...)` uses `createProcessorOptions.abortSignal` when supplied, otherwise it forwards the provided Fetch `Request.signal` through an action-scoped signal to `createProcessor(...)`; its forwarding listener is removed when the action settles so long-lived host signals do not retain completed processors. Express adapters that synthesize a Fetch `Request` should connect that signal to the underlying response/request close event if they want abandoned HTTP actions to stop the underlying graph run.

For an early async result, action settlement means the response is available, not
that the processor lifecycle has ended. The HTTP processor promise remains owned
internally until completion. The WebSocket gateway may publish
`action.completed` at that foreground boundary, but it retains the active run and
processor in local capacity until `waitForRunCompletion()` settles.

Keep the stale-revision modal CSS fallback-safe inside `RIVET_WEB_APP_RENDERER_CSS`: hosted web-app pages may run outside the desktop shell and should still show an opaque blocking modal backdrop even when a browser lacks newer CSS color functions.

Web-app Button actions keep their authored label while running and show the shared
circular running indicator to its right. The disabled running Button and its **Abort**
control use the same control styling and height in both React preview and the
generated hosted renderer; the running Button keeps equal horizontal padding as
its label grows to accommodate the spinner. Chat uses the same **Abort** wording
for its cancellation control.

Markdown safety is enforced after parsing as well as during raw-HTML handling.
Core exports `RIVET_MARKDOWN_SANITIZER_POLICY`; the desktop renderer applies it
with DOMPurify, and hosted HTML embeds the same DOMPurify browser build and policy.
The allowlist keeps normal Markdown structure and safe links while removing active
elements, event attributes, inline styles, SVG, and unsafe or unknown URL schemes.

Keep hosted and desktop web-app output stringification aligned: a missing UI state key (`undefined`) renders as an empty output, while an explicit post-action `null` value can still render as `null` in JSON mode. This prevents initial Output components from showing `null` before any graph action has written to their data key.

The Node CJS bundle maps `import.meta.url` to `__filename` in [`packages/core/bundle.esbuild.cjs`](../packages/core/bundle.esbuild.cjs). Keep that mapping while [`webAppAssets.ts`](../packages/node/src/webAppAssets.ts) resolves packaged browser-side assets such as `marked/marked.min.js`; ESM uses `import.meta.url`, and CJS needs the bundled filename as the equivalent resolver base.

### Runtime-speed characterization

Runtime-speed work for programmatic Node execution is guarded from the Node
package first. [`packages/node/test/runtimeSpeedEquivalence.test.ts`](../packages/node/test/runtimeSpeedEquivalence.test.ts)
pins result and error compatibility across `runGraph(...)`,
`createProcessor(...).run()`, `createGraphRunner(...).run(...)`, and direct
`GraphProcessor.processGraph(...)` execution for provider-free headless
fixtures. It covers per-run inputs/context, branching DAGs, async Delay nodes,
missing-required-input exclusion, control-flow exclusion, Code, Expression,
repeated and changing-input subgraphs, nested subgraphs, dynamic `Call Graph`
dispatch, `Referenced Graph Alias` dispatch through a custom
`projectReferenceLoader`, thrown Code errors, and abort signals.

[`packages/node/bench/runtimeSpeed.bench.ts`](../packages/node/bench/runtimeSpeed.bench.ts)
is the repeatable benchmark harness. Run it with `yarn bench:runtime-speed`, or
tune it with `RIVET_RUNTIME_BENCH_ITERATIONS`,
`RIVET_RUNTIME_BENCH_WARMUP_ITERATIONS`, `RIVET_RUNTIME_BENCH_SAMPLES`,
`RIVET_RUNTIME_BENCH_SESSIONS`, `RIVET_RUNTIME_BENCH_FILTER`,
`RIVET_RUNTIME_BENCH_OUTPUT`, and `RIVET_RUNTIME_BENCH_JSON`. The JSON payload
records command, commit, date, OS, CPU, Node version, warmups, iterations,
samples, sessions, filter, output path, JSON mode, dirty working-tree status,
raw timings, mean, median, p75, p95, min/max, standard deviation, coefficient
of variation, and 95% confidence bounds.
When the output path is relative and starts with `packages/`, the benchmark
resolves it from the repo root so repo-relative commands such as
`packages/node/bench-results/example.json` do not create nested package
directories when run through `yarn workspace`.

The benchmark matrix measures one-shot `runGraphInFile(...)`, loaded-project
`runGraph(...)`, reused and fresh `createProcessor(...)`, `createGraphRunner(...)`,
direct processor execution, cheap text chains, wide fan-in DAGs, Subgraph and
nested-Subgraph calls, repeated same-input and changing-input subgraph calls,
dynamic graph dispatch, referenced-graph dispatch, Expression and Code chains,
lazy preprocessing, project loading, and CodeRunner compile/run paths. The
benchmark script rebuilds the core ESM package first because the Node workspace
imports `@valerypopoff/rivet2-core` through its package export surface.
Benchmarks are diagnostic only; correctness remains pinned by the equivalence
tests.

For production-shaped local analysis, the benchmark also looks for an ignored
`.fixtures/graph-fixture.rivet-project` file. When present, it adds `local real
workflow fixture` rows that run the fixture's `metadata.mainGraphId` with no
explicit inputs, relying on the graph's own mocked/default Graph Input values.
Keep that fixture local and ignored because it can contain production-shaped
payload data. Use `RIVET_RUNTIME_BENCH_FILTER='local real workflow fixture'` to
run only these rows.

The default Subgraph runtime speed pass is closed. The final local
real-workflow fixture run measured explicit compatible rollback
`createProcessor(...)` at about 33.7 ms mean, default fresh
`createProcessor(...)` at about 29.5 ms mean, and reused default
`createProcessor(...)` at about 29.2 ms mean. The cleanup did not keep the
experimental opt-in profiles or native prototype because the default TypeScript
runtime met the target for the production-shaped fixture.

[`packages/node/bench/runtimeAttribution.bench.ts`](../packages/node/bench/runtimeAttribution.bench.ts)
is the diagnostic attribution harness for that local fixture. Run it with
`yarn bench:runtime-attribution` and optionally set
`RIVET_RUNTIME_ATTRIBUTION_OUTPUT` to write a JSON artifact. It intentionally
uses `captureNodeTimings` and a profiling cached CodeRunner, so its numbers are
for attribution only rather than clean before/after speed claims. It reports
fixture load/run wall time, node-type duration totals, graph summaries, top
nodes, fixture CodeRunner cache/compile/invocation/execution buckets, coarse
`GraphProcessor` runtime phase buckets, `createProcessor(...)` construction
time, and small synthetic CodeRunner scenarios. Runtime phase buckets are
diagnostic and can be inclusive across nested graph/subgraph calls; use them to
choose the next optimization target, not as standalone proof that the
unprofiled runtime got faster. Its profiling runner follows the normal Node
runner's lazy narrow interpolation-resolver contract, so JSONPath and special
interpolation roots remain measurable without pulling in the full `Rivet` API.
Like the speed benchmark, relative attribution
output paths that start with `packages/` resolve from the repo root.

A later fixture-focused speed pass kept only one low-risk runtime optimization:
default `CachedNodeCodeRunner` instances cache immutable invocation plans by
permission shape plus graph-input/context argument presence, while still
rebuilding the actual argument values for every invocation. The representative
fixture benchmark used 3 sessions, 15 samples per session, 20 measured runs per
sample, and 5 warmup runs per sample. Against the stable baseline artifact
`fixture-speedup-baseline2-f7d72213-20260525-182552.json`, the after artifact
`fixture-speedup-after-invocation-plan-f7d72213-20260525-183526.json` measured:

| Fixture row                   | Baseline mean | After mean | Mean delta | Baseline p95 | After p95 | P95 delta |
| ----------------------------- | ------------: | ---------: | ---------: | -----------: | --------: | --------: |
| `loadProjectFromFile(...)`    |     20.034 ms |  19.686 ms |     -1.74% |    20.619 ms | 20.287 ms |    -1.61% |
| `runGraphInFile(...)`         |     49.333 ms |  49.015 ms |     -0.64% |    52.186 ms | 53.051 ms |    +1.66% |
| loaded `runGraph(...)`        |     28.066 ms |  27.468 ms |     -2.13% |    29.334 ms | 28.392 ms |    -3.21% |
| fresh `createProcessor(...)`  |     27.636 ms |  26.921 ms |     -2.59% |    29.365 ms | 28.451 ms |    -3.11% |
| reused `createProcessor(...)` |     27.776 ms |  26.971 ms |     -2.90% |    29.397 ms | 27.884 ms |    -5.15% |

Treat this as a modest cleanup win, not a significant runtime breakthrough. The
result is below the 10% threshold used for fixture-speed claims. Further large
gains likely need a higher-cost compiled-code reuse strategy with strict
invalidation and state-isolation rules, or workflow-level consolidation of many
tiny helper nodes.

The same fixture was also used to check how Node heap limits affect fresh
`createProcessor(...).run()` latency. This was measured against the built Node
package on Windows with Node `v22.22.3`; each heap cap used 15 samples, 20
measured runs per sample, and 5 warmup runs per sample. The benchmark varied
only `--max-old-space-size` and loaded the fixture once before measuring fresh
processors:

| Node heap cap |      Mean |    Median |       p95 | Takeaway                                      |
| ------------: | --------: | --------: | --------: | --------------------------------------------- |
|         64 MB | 59.812 ms | 59.809 ms | 63.841 ms | Too low; GC pressure roughly doubles runtime. |
|         80 MB | 33.007 ms | 32.820 ms | 37.510 ms | Usable but still measurably slower.           |
|         96 MB | 31.358 ms | 31.230 ms | 35.149 ms | Near the normal plateau.                      |
|        128 MB | 30.751 ms | 30.253 ms | 35.815 ms | Safe practical floor for this fixture.        |
|        256 MB | 30.875 ms | 30.769 ms | 34.042 ms | No material speedup over 128 MB.              |
|        512 MB | 30.734 ms | 30.567 ms | 33.775 ms | No material speedup over 128 MB.              |
|       1024 MB | 30.806 ms | 30.498 ms | 34.601 ms | No material speedup over 128 MB.              |
|       2048 MB | 29.883 ms | 29.672 ms | 33.298 ms | Slight best run, within normal noise.         |
|       4096 MB | 30.756 ms | 30.631 ms | 33.277 ms | Baseline large heap.                          |

Treat Node heap size as a floor, not a latency tuning knob: this workload gets
hurt by very tight heaps, but it does not get meaningfully faster once the
process has roughly 96-128 MB of V8 heap. More physical RAM still matters when
the host would otherwise page, when many workflow processes run concurrently,
or when real workflows allocate much larger values than this fixture.

The fixture was also measured under Docker CPU quotas to approximate slower or
throttled compute. This run used `node:20-alpine`, fixed the Node heap at
512 MB, and used 15 samples with 10 measured runs per sample. Docker Desktop on
the measuring machine exposed only 3 CPUs to containers, so `--cpus=4` was not
available and the `unlimited` row means "up to Docker's configured 3 CPU
ceiling":

| Docker CPU quota |       Mean |     Median |        p95 | Takeaway                                                |
| ---------------: | ---------: | ---------: | ---------: | ------------------------------------------------------- |
|         0.25 CPU | 226.911 ms | 210.018 ms | 358.600 ms | Too throttled; latency is about 5.7x the unlimited row. |
|          0.5 CPU |  97.938 ms |  91.349 ms | 159.430 ms | Still heavily throttled; about 2.45x the unlimited row. |
|            1 CPU |  48.234 ms |  46.360 ms |  79.378 ms | Usable but still about 21% slower than unlimited.       |
|           2 CPUs |  44.555 ms |  43.570 ms |  52.182 ms | Near the local Docker ceiling, about 12% slower.        |
|           3 CPUs |  39.616 ms |  38.714 ms |  47.663 ms | Equivalent to the Docker ceiling within noise.          |
|        Unlimited |  39.922 ms |  38.680 ms |  49.116 ms | Baseline for this Docker setup.                         |

Treat CPU quota as a real latency knob for backend/container sizing. Unlike the
heap benchmark, the sub-1-CPU rows degrade sharply. Docker absolute timings are
not directly comparable to host timings because they include container,
filesystem, VM, and Node-version differences, but the relative shape is useful:
very small CPU shares hurt this workflow much more than modest heap changes.

`createGraphRunner(...)` is the production-facing reuse path for Node
integrations that load a stable project graph once and run it many times. It
resolves graph selection, registry/plugin setup, Node defaults, settings,
plugin env, tokenizer, code runner, and project-reference loading at creation.
Each `runner.run(...)` converts loose `inputs` and `context` values separately,
owns its own `abortSignal`, and uses a fresh run-scoped `GraphProcessor` so
Global node values and mutable node state do not leak between backend requests.
The runner does not expose an execution-mode selector; it stays on the standard
TypeScript runtime.

`createProcessor(...)` keeps the endpoint-style default policy for callers
that create a fresh processor, run it once, and discard it.
[`createProcessorRuntimePolicy.ts`](../packages/node/src/createProcessorRuntimePolicy.ts)
owns this internal split. Omitted `runtimeProfile` enables a run-scoped runtime
cache for root and subprocessor execution plans, the default cached Node
CodeRunner when no custom `codeRunner` is supplied, and the internal
`fast-acyclic` scheduler for eligible graphs. Unsupported graphs fall back
inside `GraphProcessor` to compatible scheduling for that graph. Remote Debugger
and trace-sensitive runs still force the compatible policy. The only documented
rollback profile is `runtimeProfile: 'compatible'`, which forces the fully
compatible path. Unknown profile strings from untyped JavaScript callers are
also treated as compatible. The fast scheduler follows the compatible path's
reverse-reachable start-node set with an iterative walk and ignores
stale/invalid target-port connections when unlocking downstream nodes, so deep
eligible graphs and stale graph-shape edge cases do not become observable just
because a faster scheduler is active.

There are two intentional runtime-observability paths:

| Path                                                                                                                       | Default policy                                                                                                                                                          | Why                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ordinary headless endpoint-style execution (`createProcessor(...)` with no `runtimeProfile`, and eligible `runGraph(...)`) | Uses run-scoped execution-plan caching, the cached default CodeRunner when no custom runner is supplied, and the internal `fast-acyclic` scheduler for eligible graphs. | The public contract is final outputs, errors, callbacks, and normal processor events; this path has compatibility tests and fixture benchmarks.                                                              |
| Remote Debugger, trace-sensitive runs, CLI `serve --stream` / `--stream-node`, and explicit `runtimeProfile: 'compatible'` | Forces the compatible scheduler/policy.                                                                                                                                 | The execution order itself is user-visible: node start/finish/excluded ordering, trace text/SSE payload order, live running state, nested graph lifecycle ordering, and debugger timing can all be observed. |

Do not "simplify" this into one always-fast policy unless Remote Debugger,
trace, and CLI streaming runs first get their own golden lifecycle tests,
nested-subgraph coverage, abort/race coverage, manual debugger/manual SSE
validation, and benchmark evidence. Custom
`codeRunner` instances always win; the Node cached CodeRunner is only used when
no custom runner was supplied. Recording remains supported because the default
path still emits normal processor events. `runGraph(...)` intentionally ignores
any untyped `runtimeProfile` property and uses only the default-safe internal
policy selected by its own observable-run guards.

The fixture speedup pass made that scheduler/cache policy the default omitted
`createProcessor(...)` path only after compatibility characterization and
repeated benchmark runs. The saved artifacts were:

- `packages/node/bench-results/fixture-speedup-runtime-attribution-20260525.json`
- `packages/node/bench-results/fixture-speedup-direct-scheduler-20260525.json`
- `packages/node/bench-results/fixture-speedup-createprocessor-default-fast-20260525.json`

The full `createProcessor(...)` benchmark used 3 sessions, 15 samples per
session, 20 measured runs per sample, and 5 warmup runs per sample:

| Fixture row                                      |      Mean |    Median |       p95 | Note                                                                               |
| ------------------------------------------------ | --------: | --------: | --------: | ---------------------------------------------------------------------------------- |
| Fresh compatible rollback `createProcessor(...)` | 33.728 ms | 33.817 ms | 35.962 ms | Explicit `runtimeProfile: 'compatible'`.                                           |
| Fresh default `createProcessor(...)`             | 29.543 ms | 29.671 ms | 32.403 ms | Omitted profile; about 12.4% faster mean than compatible rollback.                 |
| Reused default `createProcessor(...)`            | 29.321 ms | 29.383 ms | 32.433 ms | Reuse is faster for this run, but backend endpoints usually construct per request. |

The default and compatible paths stayed equivalent in the compatibility
characterization suite, including callbacks and recorder events for covered
eligible graphs. Keep Remote Debugger and trace-sensitive runs on compatible
policy unless their observable ordering has separate coverage.

The omitted-default `createProcessor(...)` policy uses a graph boundary cache
for direct nested-graph callers. The core `GraphBoundaryCache` helper is used by
Subgraph, Referenced Graph Alias, and Loop Until definition paths plus
Subgraph/Referenced Graph Alias runtime input/output map construction. The cache
is keyed by graph object and cleared with the rest of the processor runtime
cache; it never stores final outputs. Processors with project references and
disabled loaded-project caching reset the boundary cache at run start, because
referenced project boundaries can be reloaded dynamically. Manually constructed
internal contexts can omit the resolver and nested-graph nodes will fall back to
uncached boundary derivation. Ordinary graphs without boundary-driven
nested-graph nodes keep the direct definition-loading path so simple workflows
do not pay a boundary-cache branch.

`captureNodeTimings` is an optional execution-metadata flag shared with core. It
adds `durationMs` and split-run `splitRunDurationMs` to `nodeFinish` / `nodeError` events without changing output
DataValues or project files. Headless `runGraph(...)` and ordinary
`createProcessor(...)` calls do not capture timings unless the caller passes the
flag. When `remoteDebugger` is supplied to Node `createProcessor(...)` or
`runGraph(...)`, the Node package defaults timing capture on so externally
triggered debugger runs can carry duration metadata to the app; passing
`captureNodeTimings: false` explicitly still wins. The app-executor overrides
missing internal run messages back to `false` so the editor's Node executor only
captures timings when the `Show node run durations` app setting asks for them.
Debugger processor attachments must forward this metadata on both successful
`nodeFinish` events and normalized `nodeError` payloads; do not rebuild error
messages in the debugger layer in a way that drops `durationMs` or split-run `splitRunDurationMs`.

Remote Debugger transport uses a display-safe serializer before writing websocket messages. The serializer prepares a structural-sharing display payload: JSON-safe branches are reused instead of cloned, while branches with explicit `undefined`, circular references, `BigInt`, functions, symbols, `NaN`, infinities, debugger sentinel-shaped user values, boxed primitive objects, throwing getters, or other unsafe values are replaced with display placeholders or cloned to preserve legacy display shape. Lifecycle events are still sent instead of being dropped. Runtime outputs, project YAML, and debugger wire message shape stay unchanged.

The transport benchmark lives at
[`packages/node/bench/debuggerTransport.bench.ts`](../packages/node/bench/debuggerTransport.bench.ts)
and runs with `yarn workspace @valerypopoff/rivet2-node run bench:debugger-transport`.
It asserts the new serializer's parsed websocket payload matches the old sanitize-then-stringify shape before timing either path. On the local Windows/Node 22.22.3 run that introduced the structural-sharing path:

| Case                            | Old ms/event | New ms/event | Speedup | Bytes/event |
| ------------------------------- | -----------: | -----------: | ------: | ----------: |
| nodeFinish nested object output |       0.1291 |       0.1308 |   0.99x |       31827 |
| graphFinish subgraph outputs    |       0.0604 |       0.0599 |   1.01x |       15161 |
| nodeStart fan-in inputs         |       0.1220 |       0.1139 |   1.07x |       27734 |
| non-json-safe expression output |       0.0051 |       0.0058 |   0.88x |         856 |

Large debugger outputs can still make Subgraph node `duration` exceed the sum of child node `durationMs`: the debugger must inspect and serialize values that it displays. The optimization trims clone allocation for common JSON-safe branches, but the measured serialization win is modest and it does not make Remote Debugger transport free.

Omitted-default promotion is guarded by
[`packages/node/test/defaultSafeCompatibility.test.ts`](../packages/node/test/defaultSafeCompatibility.test.ts).
That suite compares omitted default and explicit compatible one-shot
`createProcessor(...)` runs for final outputs, callback-visible events,
recorder events after serialization, partial-output callbacks, user-input
callbacks, global-set events, raised user events, Code/Expression errors,
aborts, trace fallback, Remote Debugger fallback, custom CodeRunner ownership,
custom `projectReferenceLoader` behavior, and concurrent runs over the same
project object. Dynamic graph-dispatch fixtures such as `Call Graph` and
`Referenced Graph Alias` also have output-equivalence guards that intentionally
do not pin independent root-node event order. Recorder parity is checked
against the serialized replay shape because JSON cannot preserve `undefined`
object properties. Subgraph node `duration` outputs are treated as
timing-dependent values, not exact compatibility values. Loaded-project
reference caching is deliberately not part of the default policy when a custom
`projectReferenceLoader` is present because it can reduce observable loader
call counts inside one run.

## `@valerypopoff/rivet-app` (`packages/app/`)

### Role

Desktop IDE frontend plus Tauri app packaging layer.

### Package metadata

- Version: `2.36.1`
- Private: yes

### Runtime shape

- React/Vite frontend under `src/`
- Tauri/Rust backend under `src-tauri/`

### Important responsibilities

- graph editor
- project workspace UX
- local and sidecar execution
- plugin loading/install UI
- prompt designer
- Evaluations UI
- debugger/data/update overlays

### Important current boundaries

- downstream package source imports core through `@valerypopoff/rivet2-core`, not by reaching into `packages/core/src/...`; the shared root ESLint config enforces that boundary with `no-restricted-imports`
- app-only convenience helpers, such as type-safe object iteration, live in the app package; shared behavior that must match core runtime semantics is exported intentionally by core first
- hosted applications in this monorepo should import Rivet's editor host from sibling workspace source paths such as `../app/src/host` and `../app/src/host.css`, then render `RivetAppHost` instead of rendering `RivetApp` directly; that host shell owns QueryClient, provider context, executor-session context, async storage bootstrap, optional post-app bridge children, lifecycle callbacks, host UI policy such as browser top-bar Menu visibility, a stable imperative workspace-host handle through `onWorkspaceHostReady` / `RivetWorkspaceHostBridge` / `useRivetWorkspaceHost`, optional hosted executor websocket configuration through `executor.internalExecutorUrl`, project-comparison helper re-exports for wrapper-owned compare UIs including node field diffs, and the shared host style entrypoint, including the Atlaskit reset that keeps canvas Markdown spacing consistent with standalone Rivet. The public workspace-host facade remains `useRivetWorkspaceHost`; its internal implementation is split under `packages/app/src/hooks/workspaceHost/`, but hosted wrappers should not import those internal operation hooks. The workspace-host handle also exposes `setProjectTabUiState(...)` and the `tabUi` open/replace option for transient wrapper-owned project-tab presentation such as preview tabs, `startOpeningProjectTab(...)` / `finishOpeningProjectTab(...)` / `cancelOpeningProjectTab(...)` for transient loading project tabs before a full snapshot is available, `updateProjectMetadata(...)` for externally owned project title/description changes on an already-open project, `markCurrentProjectClean(...)` / `markProjectClean(...)` for wrapper-owned save flows that need to re-seed Rivet's unsaved-changes baseline without reaching into app-internal dirty-state atoms or reloading the project, plus `startProjectCompare(...)` / `stopProjectCompare(...)` for wrapper-owned compare flows that need optional reference/current side labels such as `Published` / `Unpublished`. `setProjectTabUiState(projectId, { preview: true })` makes the upstream project tab render as a preview tab for the current editor session only; `{ preview: false }` clears it, closing the tab clears it automatically, and the state is never written to project YAML, project data, workspace storage, or wrapper metadata. `startOpeningProjectTab({ title, path }, { tabUi: { preview: true }, replaceCurrent: true })` creates only a loading tab and canvas placeholder; it does not create a project, dirty baseline, context state, or runnable/savable editor target. The tab itself shows only the title/preview/close affordances; the visible preloader belongs in the editor area and uses the same canvas background color setting plus Rivet's text-colored node-running circular indicator. `finishOpeningProjectTab(openingTabId, snapshot)` swaps in a real clean snapshot through the normal open path and returns `false` if the placeholder was already closed; `cancelOpeningProjectTab(openingTabId)` removes the placeholder without unsaved-change confirmation. Opening tabs count for hosted open-tab count callbacks, while callback `projectIds` still contains only real project ids. `updateProjectMetadata(..., { title }, { path, persistedExternally: true })` updates the active project metadata or inactive opened-project snapshot plus the tab title/path; when the project was already dirty, the external-persisted flag does not clear unrelated unsaved graph edits. Compare labels are transient UI state for the active compare session and are not project YAML or wrapper metadata. The style entrypoint also locks the document and Rivet app shell to the iframe viewport so modal scroll restoration cannot shift or clip the editor after fullscreen output modals close. Hosted shells must make both `Roboto` and `Roboto Mono` available, because Rivet's shared typography tokens default ordinary UI text to Roboto and explicit code/monospace surfaces to Roboto Mono.
- `RivetAppHost` provider overrides are the supported hosted integration layer for IO, datasets, env vars, persisted atom storage, static-data storage, and path policy behavior; wrappers should inject those providers instead of aliasing private globals or Tauri modules. Storage-restricted or disposable embeds can pair `MemoryAsyncStorage` with `MemoryStaticDataStore` so neither editor state nor project static data depends on browser persistence.
- `RivetAppHost` UI config is the supported wrapper layer for hiding top-level browser Menu items, persistent workspace tabs, and host-unsupported web-app editor actions. Pass `ui={{ fileMenu: { visibleItems: [...] } }}` with stable `FileMenuItemId` values to filter the canonical dropdown order and labels, including the browser-only `Rivet settings` label for the stable `settings` command id and the `Help` item for the stable `get_help` command id. Browser File-menu commands omitted from the allowlist are also rejected by `useMenuCommands`, so hidden keyboard/programmatic file actions cannot bypass the host policy; unrelated commands such as `run` still work. The one intentional override is a Save command originating from Rivet's hosted shortcut while `ui.keyboardShortcuts.saveProject` is `true`; this keeps the editor-owned Save chord usable even when the host hides its Menu row without enabling arbitrary hidden programmatic commands. Pass `ui={{ workspaceTabs: { visibleItems: [...] } }}` with stable `WorkspaceTabItemId` values to limit the Evaluations and Data Studio destinations; an empty allowlist removes their navigation surface, while contextual Welcome and active Prompt Designer tabs remain visible. Hosted/server shells can pass `ui={{ webApps: { desktopPreview: false } }}` to hide editor-side web-app preview actions such as the web-app editor's **Run detached** button while keeping `Project.uiGraphs`, YAML serialization, publishing, and Node web-app serving APIs unchanged. On a browser host the same action uses the `window.open` fallback, so the host's entrypoint must route the preview query to `RivetWebAppPreviewWindow` and any iframe sandbox must explicitly allow popups; a popup blocked by the browser is reported as an editor error. Lightweight embeds can additionally set `ui.checkForUpdates: false` and `ui.preloadCodeEditor: false`; the latter disables only idle Monaco warmup and preserves normal on-demand editors. The public config key and item-id type retain the `fileMenu` name for compatibility even though the visible top-bar trigger is labeled `Menu`. These policies do not rewrite the desktop/Tauri native application menu.
- Hosted wrappers should give editor-focused save shortcuts one owner through `ui={{ keyboardShortcuts: { saveProject: true } }}`. This opts into only `Ctrl+S` on Windows/Linux or `Cmd+S` on macOS; it does not activate New, Open, Run, Remote Debugger, or other menu shortcuts. Omitting the setting preserves Rivet's existing platform behavior, while `false` leaves the save shortcut to the host. Rivet's handler is capture-phase and stable across React rerenders, consumes repeat keydowns without dispatching another command, and intentionally remains active inside text-entry and Monaco surfaces.
- execution transport/session ownership is centralized under `src/hooks/executorSession.ts`, `src/providers/ExecutorSessionContext.tsx`, and `src/hooks/useExecutorSessionCoordinator.ts`; `src/hooks/useExecutorSession.ts` is now only a compatibility/read-only state hook that exposes `useExecutorSessionState()` plus coordinator exports
- project/graph load-save-switch sequencing is centralized under `src/hooks/useWorkspaceTransitions.ts` and `src/utils/workspaceTransitions.ts`; per-open-project executor mode restoration is part of that transition layer and uses editor tab metadata rather than project serialization
- Remote Debugger endpoints used by hosted wrappers must allow multiple simultaneous websocket clients for the same URL/port. Rivet's editor keeps one executor-session runtime per open project tab and will open independent browser WebSocket objects for different projects even when the URL is identical; if the hosted endpoint enforces a single active client and closes the previous socket when a new tab connects, the older project tab will appear to detach even though the app-side registry is correctly project-scoped.
- remembered editor-view persistence is handled app-side through `src/state/projectEditor.ts`, `src/hooks/useSyncCurrentProjectEditorState.ts`, and `src/hooks/useRestorePersistedWorkspace.ts` rather than through project-file serialization
- platform-specific capabilities are split under `src/utils/platform/*`; the old `nativeApp.ts` barrel has been removed so desktop integrations import only the capability they actually use
- because the app's Vite dev/build path resolves `@valerypopoff/rivet2-core` to core source, browser-reachable provider dependencies that are imported by core Chat v2 code may also need visibility in `packages/app/package.json`; `@ai-sdk/openai-compatible` is intentionally listed in both core and app for that PnP/Vite source-resolution boundary
- the Tauri backend under `src-tauri/` also vendors the two small Tauri v1 plugin crates it depends on under `src-tauri/vendor/` to avoid current Cargo/git-workspace metadata breakage from the upstream plugins workspace template

### Branding assets

- The source UI mark is [`packages/app/src-tauri/icons/rivet-2-logo-no-background.svg`](../packages/app/src-tauri/icons/rivet-2-logo-no-background.svg). It is the Rivet shape with no underlay, and consumers should color the paths for their background. The app's dark welcome screen imports a white copy at [`packages/app/src/rivet-2-logo-no-background.svg`](../packages/app/src/rivet-2-logo-no-background.svg), the plugin catalog uses a white copy at [`packages/app/src/assets/vendor_logos/rivet-logo.svg`](../packages/app/src/assets/vendor_logos/rivet-logo.svg), and the docs navbar uses a black copy at [`packages/docs/static/img/logo.svg`](../packages/docs/static/img/logo.svg).
- The source icon mark is [`packages/app/src-tauri/icons/rivet-2-logo-background.svg`](../packages/app/src-tauri/icons/rivet-2-logo-background.svg). It includes the black square background and is the source for app icons, favicons, and other fixed icon surfaces.
- Desktop app and installer icons are generated assets under [`packages/app/src-tauri/icons/`](../packages/app/src-tauri/icons/) and are referenced from `tauri.conf.json` through the `tauri.bundle.icon` list. Keep the existing filenames when replacing them, including the Windows `Square*Logo.png` and `StoreLogo.png` assets. Generate them from a 1024x1024 PNG rendered from `rivet-2-logo-background.svg` with `yarn workspace @valerypopoff/rivet-app exec tauri icon <source-png> -o src-tauri/icons`.
- The web app public icons mirror the generated desktop icon set: [`packages/app/public/favicon.png`](../packages/app/public/favicon.png), [`packages/app/public/favicon.ico`](../packages/app/public/favicon.ico), [`packages/app/public/Square284x284Logo.png`](../packages/app/public/Square284x284Logo.png), [`packages/app/public/Square310x310Logo.png`](../packages/app/public/Square310x310Logo.png), and [`packages/app/public/rivet-icon-macos.png`](../packages/app/public/rivet-icon-macos.png). `packages/app/index.html` and `packages/app/public/manifest.json` read these by their checked-in filenames.
- The documentation site uses [`packages/docs/static/img/logo.svg`](../packages/docs/static/img/logo.svg), [`packages/docs/static/img/favicon.png`](../packages/docs/static/img/favicon.png), [`packages/docs/static/img/social-card.png`](../packages/docs/static/img/social-card.png), and [`packages/docs/static/img/logo-banner-wide.png`](../packages/docs/static/img/logo-banner-wide.png). Docusaurus reads these through `packages/docs/docusaurus.config.js`; the checked-in static images are the source of truth for social cards and banner images.
- Documentation logo assets use the black no-background mark by default. [`packages/docs/src/css/custom.css`](../packages/docs/src/css/custom.css) inverts `img/logo.svg` in dark mode so the logo is white on dark backgrounds without adding an underlay. The docs social-card and wide-banner PNGs use the white no-background mark on a black background.
- There is no single checked-in logo generator yet. When the Rivet 2 logo changes, update the colored SVG copies, regenerate the Tauri icon set from the background SVG, refresh the app public icons, and update the docs static images together so the desktop shell, installer, web app, and documentation site stay visually aligned.

### Desktop version metadata

The desktop app package version is the version developers should bump first.
Tauri still reads `packages/app/src-tauri/tauri.conf.json` `package.version`
when naming installer bundles, and the Rust package version is tracked in
`packages/app/src-tauri/Cargo.toml` / `Cargo.lock`. Those secondary files are
generated from `packages/app/package.json` by
[`scripts/sync-desktop-version.mjs`](../scripts/sync-desktop-version.mjs).
Run `yarn sync:desktop-version` after bumping the app package version if you
want the generated metadata checked in. The release workflows and Tauri
`prepare:tauri` path also run the sync automatically before building, so stale
Tauri metadata cannot publish mis-versioned Windows filenames.

## `@valerypopoff/rivet-app-executor` (`packages/app-executor/`)

### Role

Node sidecar process used by the desktop app for Node-capable execution.

### Package metadata

- Version: `2.22.0`
- Bin: `./bin/executor-bundle.cjs`

### Main behavior

The sidecar:

- starts a debugger/WebSocket server
- binds to `127.0.0.1:21889` by default for the desktop internal sidecar, but accepts `--host <host>` / `RIVET_EXECUTOR_HOST` and `--port` / `RIVET_EXECUTOR_PORT` for hosted wrappers that need to expose the executor server from a container; custom ports must be valid TCP ports from `1` to `65535`
- accepts uploaded project/settings/static-data state
- uses `assembleRegistry()` from core's `RegistryAssembly.ts` to build a fresh registry for each graph run
- dynamically imports plugins through `importPluginInitializer()`, which handles CJS/ESM default-export interop
- runs graphs dynamically using `rivet-node` APIs
- injects a sidecar-only worker-backed `CodeRunner` so most Code-family JavaScript runs in a fresh Node worker thread instead of blocking unrelated node completion events on the sidecar's main event loop
- bridges permitted Code-family `console.*` calls from the worker/current-thread fallback into `codeConsole` WebSocket messages so the app can replay them in the renderer console for the active editor run
- supports preload, pause, resume, abort, and user-input messages
- supports editor run-from execution by accepting startup `preloadData` in the same `run` message as explicit `runToNodeIds`; the sidecar applies that preload after creating the processor and before calling `run()`

When several app tabs connect to the same sidecar, the sidecar tracks which
websocket client created each `GraphProcessor`. Processor lifecycle broadcasts
and `codeConsole` messages are sent only back to that originating client, and
client control messages such as abort, pause, resume, and user input are routed
only to processors started by that same client. Control messages also carry the
active remote run request id when the app knows it, and `startDebuggerServer`
filters the client's processors to that matching request before invoking the
control method. This protects overlapping runs that share one client or URL,
while preserving legacy unscoped controls for clients/processors without request
ids. This lets multiple Node-mode project tabs share one sidecar URL/port
without one tab stealing another tab's terminal events or controls. Uploaded
project/settings/static-data state and dataset proxying follow the same client
boundary: the app-executor sidecar keeps debugger state and a
`DebuggerDatasetProvider` per websocket client, so one open project tab cannot
overwrite another tab's uploaded project or consume another tab's dataset
request/response ids. Editor execution caches are scoped by websocket client and
project id for the same reason: two tabs with the same project id but different
unsaved editor state must not share cached node execution helpers through the
process-wide sidecar. The sidecar passes `createProcessor(...)` a client-scoped
debugger wrapper, so processor ownership is registered at debugger attach time
rather than after processor construction; controls sent during run startup must
still see the processor as owned by the originating websocket.

The worker-backed runner is scoped to the app executor. `@valerypopoff/rivet2-node`
compatible-profile `createProcessor(...)` callers still use `NodeCodeRunner` by
default unless they pass a custom `codeRunner`; omitted-default
`createProcessor(...)` and eligible `runGraph(...)` calls can use the run-scoped
cached Node CodeRunner when no custom runner is supplied. Code-family nodes that
request the `Rivet` capability fall back to current-thread execution inside the
sidecar for compatibility.

For ordinary Code (legacy), Code, and Expression node execution, the app executor
keeps a small pool of prewarmed single-use workers. Each run still consumes a
fresh worker and terminates it after the result so `globalThis` state and
`require()` module cache do not leak between runs, but worker startup is moved
out of the hot path for the next run. The default pool size is `2`;
hosted/runtime environments can set `RIVET_CODE_RUNNER_WORKER_POOL_SIZE` to tune
it or set it to `0` to disable prewarming.

The shared pool is created lazily by the code runner module, while the
app-executor sidecar explicitly prewarms it during startup before announcing the
executor websocket. Idle workers are unrefed and guarded with error/exit cleanup
so an unexpected idle-worker failure is removed from the pool and replenished
without turning into a top-level sidecar error.

The worker runner has three ownership layers. [`AppExecutorWorkerCodeRunner.mts`](../packages/app-executor/bin/AppExecutorWorkerCodeRunner.mts)
is the `CodeRunner` orchestration layer: it prepares hosted runtime libraries,
chooses worker execution versus the `includeRivet` current-thread fallback, and
keeps the sidecar console bridge for fallback runs. [`codeRunnerWorkerPool.mts`](../packages/app-executor/bin/codeRunnerWorkerPool.mts)
owns pool size configuration, shared prewarm/shutdown lifecycle, idle-worker
checkout, replenishment, stats, and cleanup. [`codeRunnerWorkerHost.mts`](../packages/app-executor/bin/codeRunnerWorkerHost.mts)
owns the string-evaluated worker source, worker creation, ready/result message
handling, worker-exit errors, worker-side console forwarding, and error
deserialization. Keep the worker source string close to worker creation unless
the desktop package pipeline is verified on every supported platform; ordinary
Code-family runs still consume one fresh worker and terminate it after the
result.

Code-family `require()` resolution is intentionally configurable for hosted runtimes.
Both public `NodeCodeRunner` and the app-executor worker runner honor
`RIVET_CODE_RUNNER_REQUIRE_ROOT` and `RIVET_CODE_RUNNER_REQUIRE_ANCHOR`. By
default they resolve modules from the process working directory through the
synthetic `__rivet_node_code_runner__.cjs` anchor. Hosted wrappers can point the
root at a runtime-library directory instead of patching Rivet source.
Before a require-enabled or Rivet-capable Code-family node runs, the app-executor
worker runner also calls an optional global
`__RIVET_PREPARE_RUNTIME_LIBRARIES__(true)` hook when a hosted bootstrap layer
provides one. That keeps managed runtime-library sync outside Rivet core while
still giving hosted executors a stable "prepare, then resolve" seam.

### Build model

The executor source is ESM (`.mts`) but is bundled to CJS (`executor-bundle.cjs`) by esbuild so that `pkg` can statically analyze it for native binary compilation. A custom esbuild plugin inlines `@valerypopoff/rivet2-core` and `@valerypopoff/rivet2-node` from their workspace source entrypoints instead of going through built package exports. The app-executor bundle also maps `import.meta.url` to `__filename`, matching the Node package's CJS build, because the inlined Node web-app handler lazily resolves packaged browser assets from the bundle/package location. That source mapping is part of the desktop Node-executor contract: rebuilding the sidecar during `yarn dev` must pick up current core/node execution changes even when package `dist` folders are stale.

### Architectural significance

This package is effectively the app's Node execution backend. It shares the same `assembleRegistry()` helper as the app for registry construction, keeping plugin/runtime assembly logic in one place.
It is paired with the app-side shared executor session rather than being managed independently by each remote execution hook consumer.

## `@valerypopoff/rivet2-cli` (`packages/cli/`)

### Role

Operational CLI for running or serving Rivet graphs.

### Package metadata

- Version: `2.30.0`
- Source entry: `src/cli.ts`
- Published bin mapping: `rivet -> bin/cli.js`
- Types: `dist/types/cli.d.ts`
- TypeScript build input: `src/` only; `bin/` is generated output

### Commands

Current command families:

- `list <projectFile>`
- `inspect <projectFile>`
- `doctor <projectFile>`
- `run <projectFile> [graphName]`
- `serve [projectFile]`
- `serve-app <projectFile> [uiGraph]`
- `completion`

### `list` / `inspect` command behavior

Implemented in `src/commands/list.ts`.

These commands load a `.rivet-project` file without opening datasets, creating processors, or running graphs. `list` prints a human-readable inventory, while `list --json` and `inspect` print the same machine-readable summary. The summary includes project metadata, resolved file path, graph names/IDs/main marker/node counts, web app names/IDs/component counts, Node library items, and declared plugins. Keep these commands read-only; they are discovery and scripting helpers rather than execution paths.

### `doctor` command behavior

Implemented in `src/commands/doctor.ts`.

`doctor` loads a `.rivet-project` file and reports common local/runtime readiness checks without creating processors, loading dataset contents, or mutating anything. It checks graph count, stale/missing main graph state, web app count, Node library item count, declared plugins, project-reference hint paths, and the adjacent or explicit `.rivet-data` file path. Missing dataset files are informational by default and become errors only with `--require-dataset-file`. Human output is for users; `--json` is the stable scripting surface. Keep this command conservative: it should catch obvious CLI/runtime setup problems, not become a full semantic graph linter.

### `run` command behavior

Implemented in `src/commands/run.ts`.

Supports:

- graph selection by name/ID
- stdin JSON object inputs through `--inputs-stdin`
- JSON file inputs through `--inputs-file`
- repeated `--input key=value`
- repeated `--input-json key=json`
- repeated `--context key=value`
- repeated `--context-json key=json` and `--context-file`
- project-adjacent or explicit `.rivet-data` files through `NodeDatasetProvider`
- project-reference resolution through the resolved `projectPath`
- selected-output and unwrapped-output printing, with `--output-key` and `--unwrap-output` treated as mutually exclusive selectors before the project is loaded or executed
- optional cost suppression
- the same provider option override flags as the server commands

Internally:

- resolves the project file
- loads `.env` before creating the processor, matching the server commands
- loads the project through `rivet-node`
- parses command input through `src/commandInputs.ts`, which rejects non-object top-level JSON, allows empty string values, preserves `=` characters inside values, and wraps structured JSON values as Rivet Data Values. Raw JSON objects become `object` values; homogeneous raw JSON arrays become typed array Data Values such as `string[]`, `number[]`, `boolean[]`, or `object[]`; mixed, empty, null-containing, or nested arrays become `any[]` instead of guessing a narrower type.
- creates a dataset provider from either `--dataset-file` or the project-adjacent `.rivet-data` path
- validates missing or stale main graph references before processor creation, using positional `rivet run <projectFile> <graph>` suggestions rather than `serve --graph` suggestions
- omits provider override fields unless the matching CLI flag is supplied, preserving `rivet-node`'s normal environment fallback behavior
- builds a processor
- runs it
- prints JSON outputs

### `serve` command behavior

Implemented in `src/commands/serve.ts`.

Supports:

- Hono-based HTTP serving
- optional dev reload mode
- optional graph selection
- optional graph-by-path routing
- URL-safe named endpoint aliases at `/endpoints/:endpointName`
- bearer-token auth through `--bearer-token` or `RIVET_CLI_BEARER_TOKEN`
- exact-origin CORS headers through repeated `--cors-origin`
- unauthenticated `GET /healthz`
- project-adjacent or explicit `.rivet-data` files through `NodeDatasetProvider`
- project-reference resolution through the resolved `projectPath`
- selected output unwrapping through `--unwrap-output`
- optional SSE streaming
- optional single-node streaming
- explicit host binding through `--host`, defaulting to `0.0.0.0` for Docker-friendly serving
- LLM/OpenAI-related option overrides

Architecturally, it is a thin HTTP wrapper around `rivet-node` processor creation and streaming helpers. Request bodies are parsed through the same object-input helper as `run`, so empty bodies become `{}` and arrays/primitives are rejected before execution. Project-file lookup resolves relative paths to absolute paths, handles directory inputs, and uses platform path helpers for suggestions so Windows paths do not get split with POSIX-only separators. Graph validation also checks that a stored main graph ID actually exists before the server starts. Non-streaming `run` and `serve` requests use the default omitted-profile Node runtime policy, so eligible headless runs get the automatic fast scheduler/cache path. `serve --stream` and `serve --stream-node` explicitly pass `runtimeProfile: 'compatible'` because those modes expose node lifecycle events over SSE, making scheduler ordering part of the client-visible contract.

`serve` is implemented around a testable Hono app factory rather than binding a port directly in the command handler. Keep HTTP behavior such as auth, CORS, timing headers, endpoint alias validation, and JSON error envelopes in the CLI package; do not move wrapper-specific project resolution, recordings, or managed runtime-library behavior into the CLI. Shared CLI option builders own repeated dataset, provider, bearer-token, and CORS flags so `run`, `serve`, `serve-app`, and `doctor` do not drift. `serve` and `serve-app` use the shared HTTP server lifecycle helper for Hono binding and shutdown handling. Malformed request JSON and graph-selection problems return `400`; unexpected graph execution failures return `500`.
When `--save-datasets` is used, the CLI warns that mutations are persisted by this single server process and are not a production concurrency policy.

### `serve-app` command behavior

Implemented in `src/commands/serveApp.ts`.

Supports:

- serving one project-contained Rivet web app by UI graph name or ID
- automatic selection when the project contains exactly one web app
- `GET /`, `GET /app.json`, and `POST /actions/run` through `createRivetWebAppHandler(...)`
- optional base-path mounting through `--base-path`
- optional dev reload mode through `--dev`, which reloads the project and recreates the dataset provider per web-app request
- optional opaque revision consistency through `--revision-key`
- the same host, bearer-token, CORS, dataset, provider-option, and project-path behavior as `serve`

The CLI uses the Node package web-app serving API directly and does not duplicate renderer or UI-action protocol code. Both server commands pass `--host` to the Hono Node server and format startup URLs through the shared CLI HTTP helper so IPv4, hostnames, and IPv6 bindings are displayed consistently. Production wrapper servers should still prefer `createRivetWebAppHandler(...)`, `renderRivetWebAppHtml(...)`, or `runRivetWebAppAction(...)` directly so wrappers can own authentication, endpoint slug mapping, project materialization, recordings, telemetry, and deployment policy.
In `--dev` mode, the selected web-app ID is pinned at startup so adding a second web app during reload does not make later requests ambiguous; project reload failures return JSON `500` responses instead of being conflated with missing routes.
`/healthz` is reserved for the CLI health endpoint and cannot be used as the web-app base path.
`serve-app --bearer-token` protects the HTML route too; browser navigation cannot attach that header by itself, so browser-facing deployments should put authentication in a reverse proxy or wrapper-owned session layer.

### Docker image behavior

The CLI package's `prepack` script only builds the package; it deliberately does not copy the repository root README over the package-local CLI README. The CLI `verify` script runs build, lint, tests, package smoke, and a dry-run npm pack so release checks exercise the generated package contents. `smoke:package` creates packed tarballs from package-local metadata plus built files, checks that the generated CLI bin/type files are present, installs the local package tarballs into a temporary npm project, runs the direct built `bin/cli.js` against the checked-in example project, and also checks the installed `rivet` command through offline `npm exec`. Installed-package smoke subprocesses clear inherited Yarn PnP `NODE_OPTIONS` preloads so the check behaves like a normal npm installation even when launched from a Yarn workspace script. `smoke:docker` is opt-in because it requires a Docker daemon; it builds a temporary image from the current local package tarball plus the real entrypoint, runs the image against the example project, and removes the temporary smoke image afterward.

Public workspace package manifests intentionally do not define a `publish` lifecycle script. Direct `npm publish` from `packages/core`, `packages/node`, `packages/evaluations`, or `packages/cli` is not the supported release path because those manifests can still contain workspace-only metadata and dependencies. Use the root npm publish script, which stages package-manager-neutral manifests before publishing.

The CLI Docker image entrypoint runs the globally installed `rivet` binary as `rivet serve /project` when no CLI subcommand is passed, so project files should be mounted at `/project` and the container does not need `npx` or package resolution at runtime. If the first argument is `completion`, `doctor`, `list`, `inspect`, `run`, `serve`, or `serve-app`, the entrypoint runs that CLI command directly, which lets the same image inspect projects or host web apps without overriding the Docker entrypoint. CLI shell scripts are kept LF-only through `.gitattributes` because they run inside Linux containers. `docker-publish.sh` reads the package version from `packages/cli/package.json`, passes it into the Dockerfile as `RIVET_CLI_VERSION`, and tags both amd64 and arm64 images with that same version. The Dockerfile's default build arg is only a local-build fallback and should be kept in sync with the package version when the CLI version is bumped.

## `@valerypopoff/rivet2-evaluations` (`packages/evaluations/`)

### Role

Portable, executor-agnostic evaluation engine shared by the app, CLI, and host integrations.

### Package metadata

- Version: `2.30.0`
- Main: `dist/cjs/bundle.cjs`
- Module: `dist/esm/index.js`
- Types: `dist/types/index.d.ts`

### What it contains

- suite, typed-dataset, case, evaluator, assertion, threshold, run, baseline, recording, and store contracts
- `runEvaluationSuite(...)`, `runEvaluationCases(...)`, and bounded scheduling helpers
- strict portable-JSON, binding, assertion, evaluator-result, threshold, and run normalization
- canonical execution provenance and compact baseline snapshots
- versioned dataset JSON and suite-plus-dataset bundle transfer
- executor-agnostic `EvaluationGraphRunner`, run-evidence `EvaluationRunStore`, and complete instance-persistence `EvaluationStore` interfaces

### Runtime model

The runner maps an evaluation dataset into a target graph, executes every enabled case for the configured trials, and then either applies pass/fail checks or combines evaluator-graph scores. Evaluators use explicit Graph Input bindings from target outputs, dataset fields, or evaluation-context objects; the five-input legacy context envelope remains a compatibility fallback. The graph-facing scoring contract is 0–100, while stored aggregates remain normalized internally.

Execution, quality, and accounting are independent result dimensions. A benchmark runs only the target and deliberately reports quality as not evaluated. Hosts supply the actual graph runtime and persistence. `EvaluationRunStore` is the narrow evidence/history contract used by non-UI callers; `EvaluationStore` extends it with the reusable library of suites, datasets, compact baselines, and legacy-project migration markers so an app or hosted wrapper has one database ownership seam. `normalizeEvaluationLibrary()` is the shared recovery/de-duplication boundary for built-in and hosted stores; it also removes baselines whose suite is absent. Dataset-snapshot validation enforces a matching nonempty project scope, a valid creation timestamp, and a fingerprint derived from the canonical dataset content before historical evidence can be stored. The package owns validation, bounded scheduling, cancellation, stable ordering, aggregation, provenance, and portable result contracts.

The Rivet app keeps every evaluation resource and retained artifact in its active `EvaluationStore`, not package-global state and not project attachment data. Desktop Rivet supplies an app-local SQLite store, the standalone browser supplies IndexedDB, and a wrapper can inject one tenant/database-backed implementation. The CLI therefore consumes an exported suite-plus-dataset bundle with `rivet evaluations run --project <file> --suite-file <bundle>`.

## `packages/docs/`

### Role

Docusaurus 3 documentation site package. Its local-search theme builds a
static offline index for the GitHub Pages site; it does not depend on Algolia,
a crawler, credentials, or a server-side search API.

### Package metadata

- Version: `2.28.1`
- Private: yes

### Script surface

- Root forwarding command: `yarn docs <script>` (for example, `yarn docs dev`)
- `yarn dev` (the local Docusaurus development server; `yarn start` remains a compatible alias)
- `yarn start`
- `yarn build`
- `yarn build:dev-search-index` (disposable search snapshot used by `yarn docs dev`)
- `yarn check:search-bundle` (validates the generated local-search index and full-results route)
- `yarn serve`
- `yarn typecheck`
- standard Docusaurus maintenance commands

### Publish model

Docs publishing is handled by the GitHub Pages release workflows. The docs
package owns local Docusaurus commands such as `yarn build`, `yarn serve`, and
`yarn deploy`, but normal release publishing does not use a root publishing
script.

`docusaurus.config.js` owns the search-theme contract. The site serves docs
from the root route, so `docsRouteBasePath: '/'` must remain aligned with the
Docs plugin. The search index must use a content-hashed filename so Pages cache
updates are safe. It indexes documentation and ordinary site pages, displays
paths/snippets and up to ten fuzzy-matched results, supports `Ctrl+K`/`Cmd+K`,
and adds a query-only highlight to the selected document. The generated index
lives only under ignored `packages/docs/build/`; verify the actual UI with a
production build and local `docusaurus serve` before changing its behavior.

The plug-in produces its index in Docusaurus's post-build hook, so the live
server cannot create it on its own. `scripts/dev.mjs` performs a disposable
`.search-dev` build using `RIVET_DOCS_DEV_SEARCH_INDEX=1`, copies its stable
`search-index.json` into the existing ignored `.promo-dev` static root, then
starts live reload with the same setting. Its browser bundle uses
`NODE_ENV=production` because the plug-in intentionally disables its search
worker in development bundles; the explicit flag, rather than `NODE_ENV`, keeps
the development static root available. This makes search usable immediately
without weakening production cache hashing. The snapshot is deliberately not a
watcher: restart `yarn docs dev` after changing searchable content.

The local-search package declares broad Docusaurus 2-or-3 ranges. The six
descriptor-specific root Yarn resolutions keep those imports on this package's
tested `3.10.1` Docusaurus release instead of allowing a second framework patch
version into the PnP graph. Update the Docusaurus stack and these descriptors
together; do not replace them with a broad namespace override.

The Docusaurus image pipeline reaches `image-size`; the root workspace applies a
small Yarn patch so its Node file-handle reads operate on a compatible Buffer under
PnP ZipFS. The patched dependency is automatically unplugged by Yarn. This is a
PnP compatibility requirement, not a second docs dependency owner.

### Current content contract

The docs package is not an archival copy of the pre-fork Rivet docs. It should
describe the current Rivet 2 surface:

- User Guide pages, especially `docs/introduction.md`, are for normal desktop-app users first; the introduction should position Rivet as a visual low-code tool for AI and non-AI workflows, quick experiments, production workflows, and the optional self-hosted web-app form through Rivet Studio Server, while runtime package, CLI, source-checkout, and wrapper embedding details belong in API Reference pages instead of the User Guide introduction
- Tutorial pages must use current app-facing labels rather than old internal names. In particular, the old `Splitting` tutorial URL is kept for link stability, but the visible tutorial is `Running Many Items` and should describe the current node run-mode control: `Run once`, `Many parallel runs`, and `Many sequential runs`
- Tutorial pages for YAML and Subgraphs should stay as practical desktop-app walkthroughs, not placeholders. They should explain the current Extract YAML / To YAML and Graph Input / Graph Output / Subgraph node flows before sending readers to the node reference
- API Reference pages under both core and node are source-backed reference pages, not empty stubs. Keep `GraphProcessor`, `DataValue`, `NodeGraph`, `Project`, `Settings`, `DebuggerEvents`, `LooseDataValue`, `RivetDebuggerServer`, and `RunGraphOptions` aligned with the current TypeScript definitions
- public packages under `@valerypopoff`: `rivet2-core`, `rivet2-node`, `evaluations`, and `rivet2-cli`
- app package names and root workspace scripts from the current manifests
- LLM Chat as the recommended chat node for new graphs, with legacy Chat called out as legacy
- Getting Started, User Guide, and Node Reference pages should teach `LLM Chat` as the default chat node for new workflows. Legacy `Chat` examples are acceptable only when the page is explicitly documenting old project/tutorial content or the legacy node itself
- Node Reference must keep one checked-in page for every built-in node type exposed by `createBuiltInRegistry()`. The app's node-settings footer links use [`packages/app/src/utils/nodeDocumentation.ts`](../packages/app/src/utils/nodeDocumentation.ts), so when adding, renaming, or removing a built-in node, update that mapping, the corresponding `packages/docs/docs/node-reference/*.mdx` page, `all-nodes.mdx`, and `sidebars.js` together.
  The mapping is exhaustive for public built-in node types. Root `yarn test:style` also runs the existing registry/page/index/sidebar coverage after building Core, so new-node documentation omissions fail the early gate. Keep the visible node-link browser check when changing how the editor exposes those links.
- User-facing docs should use `Running Many Items`, `Run once`, `Many parallel runs`, and `Many sequential runs` for node run modes. The old `Splitting` URL may remain for link stability, but new prose should avoid presenting "Split node" as the current UI label
- User-facing docs should say `workflow` / `Executing Workflows` for current graph execution concepts. The old `executing-ai-chains` URL may remain for link stability, but visible labels and prose should not present "AI chains" as the current product language
- Browser, Node, and remote executor behavior, including hosted/internal executor URL seams
- app-level plugin installation, derived project plugin YAML, missing-plugin install prompts, and read-only project-used plugin settings
- Code/Expression executor capabilities, Node-only `require` / `process`, and configurable require-root behavior
- HTTP Call retry/status/error contracts and LLM Chat retry/LLM Attempts diagnostics
- keep provider-neutral Chat v2 output assembly in `chatV2Outputs.ts` and pipeline orchestration in `chatV2Pipeline.ts` instead of adding output-shape policy back to node classes or provider adapters
- wrapper/source-checkout guidance pointing to app host seams and generated built-package artifacts rather than stale npm names
- GitHub Pages deployment at `/rivet2.0/`, with a Docusaurus Pages promotional homepage at `/`, the User Guide introduction at `/user-guide`, the remaining documentation routes kept at their existing paths, and a top-right `/download` page that reads stable Windows/macOS GitHub Release-feed metadata generated by the main-branch workflow plus developer Windows/macOS metadata generated by the develop-branch workflow
- `packages/docs/src/pages/index.tsx` owns the promotional homepage structure, `src/content/homepageContent.ts` centralizes its editable copy and links outside Docusaurus's route-generating `src/pages` directory, `src/pages/index.module.css` keeps its responsive presentation isolated from documentation articles, and `static/img/social-card-v2.png` carries the matching link-preview artwork configured in `docusaurus.config.js`. The hero presents three horizontal, selectable use-case summaries above one live Rivet window; the Foundations and Use Cases sections each own another live window. Every window loads a bundled project through the shared same-origin promo app, stays compact in the page, and enlarges the same iframe for its popup view. The docs plugin still uses `routeBasePath: '/'`; do not move the full documentation tree under another prefix merely to preserve the dedicated root page. The docs shell and landing presentation mirror the app's canonical visual modes through a deliberately small token subset: Roboto and Roboto Mono bundled through Fontsource, Molten colors in Docusaurus dark mode, and Bright colors in light mode. Keep those docs-owned mappings in `src/css/custom.css` and `src/pages/index.module.css`; importing the app's global CSS would also import editor resets and component contracts that do not belong in Docusaurus. Bundling the faces keeps the rendered typography stable when a browser, privacy setting, or offline deployment blocks third-party font requests.
- Canonical docs development builds the promo app into the ignored `.promo-dev/rivet-demo` directory and serves it through the one Docusaurus process. Do not restore a Vite Preview companion server: a separately owned port can outlive the docs launcher and serve stale HTML or mismatched assets. `dev:promo` remains only as a source-mode convenience for working on the promo host itself; it is not the landing-page development topology. The app-local promo validator owns project topology and provider-free fixture execution, while the root `check:promo-catalog` command owns cross-package parity between `promoProjectManifest.ts` and the section placements in `homepageContent.ts`; keep that docs import out of the app workspace build. The production bundle check resolves initial assets and verifies every emitted Vite-native Monaco worker, guarding against a publish layout that omits lazy language workers.
- Docusaurus footer and header links should stay limited to current Rivet 2 surfaces; do not re-add the old Community/Discord section, legacy YouTube link, or old embedded demo/testimonial sections unless those destinations become current Rivet 2 support surfaces
- Release-download actions should route to the site's `/download` page rather than direct GitHub release asset URLs, because the docs page owns the current stable/developer release channel presentation
- article typography is tuned globally in `packages/docs/src/css/custom.css`; keep body text that follows a heading visually close to that heading while preserving the larger default gap between adjacent headings

When those implementation contracts change, update `packages/docs/docs/` and
this developer-doc package reference together.

## `scripts/publish-npm-packages.mjs`

Although not itself a package, this root script is part of the operational package story.

Current behavior:

- refuses to run on a dirty git tree unless `--skip-clean-check` is passed
- verifies the public package names and lockstep package versions
- verifies that the CLI Dockerfile fallback matches that lockstep version
- rejects non-semver versions and versions outside major `2`
- validates built outputs for `@valerypopoff/rivet2-core`, `@valerypopoff/rivet2-node`, `@valerypopoff/rivet2-evaluations`, and `@valerypopoff/rivet2-cli`
- stages clean npm package directories from built artifacts
- rewrites internal `workspace:^` dependencies to the same public `^2.x` package version
- skips package versions that already exist on npm
- publishes only core, node, Evaluations, and cli under the `@valerypopoff` scope

The lockstep version check reads the package manifests directly. For a
main-branch npm release, update all four public package versions together:
`packages/core/package.json`, `packages/node/package.json`,
`packages/evaluations/package.json`, and `packages/cli/package.json`. The desktop
app version in `packages/app/package.json` is separate and drives Windows
installer filenames, not npm package publishing.

It does not publish the app, the app executor, or Docker images. The main-branch
npm workflow is the canonical automation path for this script. That workflow
verifies a clean checkout before installing dependencies, then verifies after
the build that only Yarn install-state artifacts and generated publish artifacts
changed. It then calls this script with `--skip-clean-check` because the workflow
owns its own post-build clean-tree check. Publishing uses the configured
`NPM_TOKEN` secret or npm trusted publishing. It intentionally does not preflight
with `npm whoami`, because npm treats that as an account-identity operation that
bypass-2FA granular publish tokens cannot perform. That check excludes
`.yarn/install-state.gz`, `packages/core/dist`, `packages/node/dist`,
`packages/evaluations/dist`, `packages/cli/dist`, `packages/cli/bin`, and
`packages/cli/tsconfig.tsbuildinfo` outputs, but it does not exclude the tracked
`.yarn/cache`, `.pnp.cjs`, or `.pnp.loader.mjs` inputs. Yarn-generated drift in
those files should block publishing until it is committed.

## `scripts/create-built-package-artifacts.mjs`

Although not itself a package, this script is the wrapper-facing artifact
contract for exact-checkout builds. It validates already-built outputs and
stages package-manager-neutral artifacts under `.rivet-built-packages` by
default.

Supported targets:

- `--target runtime`: `rivet2-core` + `rivet2-node`; this is the default.
- `--target hosted-web-deps`: `rivet2-core` + Evaluations.
- `--target executor-runtime`: `rivet2-core` + `rivet2-node` + app-executor.
- `--target wrapper`: all wrapper-facing artifacts.
- `--include core,node,evaluations,app-executor`: custom artifact set.

For package artifacts, workspace dependencies are rewritten to local `file:`
dependencies inside the staged artifact set. Custom `--include` sets
automatically add required local artifacts, so selecting `node` or `evaluations`
also stages `core`. For app-executor, the script copies
`bin/executor-bundle.cjs` and the generated `dist/` sidecar artifacts, but not
build metadata such as TypeScript build-info files.

Every run writes `rivet-build-artifacts.json` with schema version, generation
time, target, resolved Rivet revision, source ref, and artifact paths. CI jobs
that bootstrap Rivet without `.git` should set `RIVET_SOURCE_REVISION=<sha>` or
pass `--revision <sha>` so artifact caches are keyed to the exact upstream
commit. Set `RIVET_SOURCE_REF=<branch-or-tag>` when the manifest should also
record the configured source ref.

The script intentionally does not build workspaces itself; callers should run
the matching root build target first. This keeps Dockerfiles explicit about
which build layers are expensive and cacheable.

## Package-Level Refactor Guidance

The five private Studio Server packages are documented in
[Studio Server repository structure](./studio-server/repo-structure.md) and
[architecture](./studio-server/architecture.md). They are part of this monorepo,
but are not members of the public npm publication set. Their API, web, executor,
shared, and bootstrap responsibilities must be included when changing a public
Rivet host/runtime boundary.

- Treat `core` as the compatibility center of gravity.
- Treat `node` as the Node-default runtime adapter, not just a re-export package.
- Treat `app-executor` as a runtime package, not a build artifact.
- Treat `cli` as an operational wrapper around `rivet-node` rather than an independent execution engine.
- Treat `evaluations` as both a test runner and a persistence format owner for test data.
