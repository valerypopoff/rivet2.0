# Retire local storage backends

User decision, 2026-11-29: Rivet Server uses PostgreSQL and S3-compatible object
storage in every supported installation. Local development uses PostgreSQL and
MinIO. Retire SQLite/file serving, not merely its Settings option.

## Scope and invariants

- Remove SQLite and legacy-file selection, startup, online mutations and local
  upgrade UI/routes. A missing or retired storage configuration must fail before
  serving or creating local defaults; it must not silently initialize SQLite.
- Use the existing managed repositories for projects, recordings, settings,
  schedules, evaluations and runtime-library authority. Runtime caches, downloads
  and explicitly requested exports are not alternate persistent backends.
- Keep fresh access checks, recording leases/outbox atomicity, immutable artifact
  verification, publication reviews, accepted-operation drain and deployment
  transition guards intact. Preserve the managed schema and production sizing
  unless a demonstrated requirement demands otherwise.
- Do not delete or rewrite existing user data. Historical import/recovery tools
  may read retired formats only as an explicit offline input to managed storage;
  they must not be reachable as a serving fallback.
- Preserve the earlier publication/transfer work. Its pre-retirement diff and
  untracked source files are saved under Git-ignored `.data/storage-retirement/`.
  The separate broader publication-enforcement archive remains unchanged.

## Delivery checklist

- [x] Inventory runtime selection, local authority, UI, launchers and recovery imports.
- [x] Require PostgreSQL/object storage throughout serving startup and configuration.
- [x] Remove online local-resource factories, routes, UI and supervisor provisioning.
- [x] Remove retired implementation/tests/CI lanes; retain needed offline-format
      readers in an explicitly isolated maintenance boundary.
- [x] Update local development and deployment documentation and defaults.
- [x] Run type/build, repository/import checks, focused lifecycle/config tests, real
      PostgreSQL/MinIO behavior, and headless browser Settings/editor checks. Do not
      restart the expensive benchmark campaign.
- [ ] Qualify the built candidate images and hosted HA/release workflows before
      release; retain the existing staging and production transition gates.

Status: implemented and locally verified. Serving is PostgreSQL/S3-only, including
local development. This is a source change, not a production rollout; hosted
candidate-image, HA and release qualification remain release-time gates.

## Implementation and validation notes

- The 2026-11-30 [project-tree route cleanup](project-tree-route-refactor-plan.md)
  removes the always-managed selector and unreachable HTTP writes. Creation
  calls the existing guarded owner directly; older path-only mutations still
  validate and return 428. Save As admission and tree capabilities are unchanged.
  Used trusted catalog helpers remain available; this adds no storage mode or
  endpoint-execution work.
- The supported launcher already enforced the managed deployment contract.
  This retirement also removes its unused fallback owners, upgrade UI/routes,
  supervisor provision/restart protocol, settings-file reads/projections and
  filesystem runtime-library mutation worker. It does not migrate production.
- Workflow repositories and operational stores have one managed owner. The
  recording persistence queue is independent of offline file-index tooling;
  accepted-work drain and disposal ordering are retained.
- The executor uses authenticated loopback runtime settings. Local SQLite
  executor I/O and the generation-dependent runtime-library authority are gone.
  Runtime-library preparation rejects missing managed settings instead of
  selecting an existing local release. The regression check supplies a valid
  local release and proves it cannot become an authoritative fallback.
- SQLite workflow serving is replaced by a read-only legacy import adapter.
  SQLite scheduling fixtures live under tests; the scheduler opens PostgreSQL.
  Readers for original backup formats and predecessor-image rollback support
  remain isolated from normal serving. Removing them would break recovery.
- Obsolete local-upgrade/SQLite-serving/browser tests and their repeated CI
  shard are removed. The retained settings tests use the database interface.
  Current isolation contract tools now use disposable PostgreSQL/MinIO fixtures;
  the expensive historical benchmark campaign is not being rerun.
  The obsolete filesystem/Compose-profile compatibility wrapper and its four
  root commands are removed; use the managed integration and launcher tests.
- The image smoke uses the supported managed Compose builder, including schema
  preparation, PostgreSQL, MinIO, separate control/execution roles and the real
  supervisor. Its old entrypoint override and online SQLite conversion rehearsal
  are removed. Managed HA, staging qualification, immutable scans and production
  transition guards are unchanged.
- `check:file-tree` rejects a runtime import path from `serve.ts` to a retired
  SQLite/file storage owner. The migration ledger retains historical blobs and
  records each removed source's current managed successor.

## Validation completed locally

- API build and final typecheck; executor build and source/runtime tests;
  bootstrap syntax checks; focused hosted-web typecheck.
- Queue, settings and lifecycle checks (61); adjacent configuration, auth and
  offline-source checks (67); runtime-library cache/lifecycle checks (21).
- A real PostgreSQL/MinIO project save, publication, endpoint run, recording
  readback and project/health deletion. The final smoke asserts no local
  project, recording, settings or SQLite files were created.
- Compiled API subprocess lifecycle tests (9), including client disconnect,
  graceful drain, abort, concurrent accepted work and persisted recordings;
  the source-mode shutdown probe also passed.
- Legacy migration copy, idempotent retry, exact verification, source-drift and
  invalid-target rejection; both original-backup and modified-backup supervised
  restore rounds passed with real compiled control/execution/evaluation and
  editor processes. Missing execution admission configuration was corrected in
  the test fixture; the runtime refusal guard and timeouts were preserved.
- Headless Playwright Settings check: PostgreSQL/object-storage UI with no
  retired upgrade tabs or requests, including the delayed-poll boundary.
- Deployment/supervisor and candidate-image contract tests; migration ledger,
  repository structure, serving import graph, test-style, CI policy, workflow
  lint, formatting and documentation links.

The first broad API sweep exposed stale filesystem/settings test fixtures.
Those failing suites were corrected and rerun, including 193 passing checks in
the affected-suite run and the separately rerun compiled lifecycle cases. The
later holistic assessment runs the complete API selection again; its result is
recorded separately below. Do not report the first failing run as a clean pass.

No production data/configuration was changed, no schema revision was added,
and no live performance or hosted CI timing was measured. Offline legacy
readers remain intentionally available for backup compatibility; they are not
selectable serving backends. Existing production rollout safeguards remain
required before this source change is released.

## Follow-up review

The review found a legacy-backup compatibility regression: changing the serving
default to managed storage also changed how an existing old settings file with
an omitted/blank storage mode was parsed. The offline importer now uses the
original filesystem default for that format. Live defaults remain managed;
malformed modes and already-managed import sources are still rejected. Regression
coverage checks original source bytes and hashes as well as target connections.

The new SQLite reader now exposes only the migration operations it needs.
Recording pages copy every source status without browser input-search workers,
family filters or child-presence aggregation. One fixture checks deterministic
pagination across successful, failed and warning records. The unused bootstrap
API-entry detector and stale local-store disposal assertions were removed.
These changes add no endpoint-path queries or per-run validation.

Follow-up verification passed: 46 focused import/configuration/runtime checks,
57 settings/recording/storage-owner lifecycle checks, and a final rerun of the
five importer/reader cases after adding subgraph coverage. API build and final
typecheck, PostgreSQL/MinIO smoke with the exact typed endpoint result and
recording readback, headless Settings verification, serving import boundaries,
test style, formatting and documentation links passed. The later holistic
assessment updates API-suite evidence below; hosted CI and published-image
qualification remain outstanding.

## Holistic assessment against 39bad60f

The supported runtime is simpler and better protected than the committed
version: one managed storage owner replaces local/managed dispatch, recording
queue ownership is separate from offline indexes, and publication/library
checks run at activation rather than adding endpoint-path work. An independent
runtime-import trace found no serving path to the legacy recording facade/index,
SQLite settings/catalog, filesystem health/evaluation stores or legacy workflow
commands. Startup, accepted-work drain, fresh access checks, immutable artifact
selection and production transition guards remain in place.

The deeper API run caught an outdated candidate-metrics assertion that still
expected `api:80`; the managed smoke probes `backend:8080`. The assertion was
corrected, and the generated Compose model now verifies metrics on the API
services only. The image-smoke workflow also retained an unused browser server
after its SQLite-rehearsal consumer was removed. Its setup/download/cleanup and
empty artifact upload were removed; editor and HA browser requirements remain
enforced by workflow policy. These are confirmed delivery/maintenance fixes,
not evidence of a production metrics exposure.

Remaining limits are explicit:

- Publishing validates the selected state, but ordinary saves can still break
  live Saved latest dependencies used by published web apps and uncaptured
  legacy endpoints. Captured endpoint releases keep their pinned dependencies.
  This pre-existing behavior is deliberately outside the focused enforcement
  scope and was not fixed by retiring storage backends.
- The original cause of the historical missing library definitions is not
  established. The reproduced transfer paths are repaired; incomplete existing
  projects are not reconstructed automatically.
- Published-image startup, hosted HA/release CI, production behavior and
  publication-load memory/latency are not freshly qualified by local tests.
  Do not revive the archived broad enforcement or restart its benchmark campaign
  as part of this assessment.

Fresh complete API selection: 1,727 cases, with 1,721 passed, one failed stale
metrics assertion and five platform skips. The corrected proxy/image suite then
passed all 26 cases; candidate-smoke contracts passed 20 and CI selection/policy
regressions passed 25. No other failure appeared in the complete run, including
the real-process shutdown, abort and concurrent-request recording cases. This is
the complete run plus its affected-suite correction, not a claim that the
original failing invocation returned green.

Workflow policy, actionlint, formatting and documentation links passed. Parsed
workflow comparison against HEAD changed only `fast-container-smoke` in the
image workflow and `deployment-contracts` in verification; HA, scan assembly and
promotion jobs are unchanged. The local source verdict is an improvement over
39bad60f, with the functional and release-qualification limits above still open.

## Commit preparation (2026-11-29)

The final local verification includes the full Studio Server build, desktop
frontend and CLI builds, Core/App lint, 332 hosted-web tests and their focused
type checks, 132 production-cutover/executor contract passes (two platform skips),
repository structure and both root/server test-style gates. The staged migration
ledger validates all 517 historical source dispositions. The earlier API,
real PostgreSQL/MinIO, supervised restore and headless
browser results above are reused for unchanged runtime/UI inputs. Private
investigation receipts and the broader enforcement snapshot remain outside this
commit. Hosted image/release and production qualification remain outstanding.
