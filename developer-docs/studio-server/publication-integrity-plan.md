# Focused publication and Node Library fixes

Status: focused implementation complete and locally verified, 2026-11-29.
Validation results and the subsequent managed-only storage retirement are
recorded below. Continuous Saved latest dependency enforcement remains deferred.
No production deployment, database migration or enforcement activation is part of this change.

## Problem and evidence

The local contribution dialog warned that its consumer list might be incomplete.
That is a reference-discovery warning, not evidence that an endpoint failed.
The investigation found missing Node Library definitions in two local saved
projects and reproduced graph/node transfer paths that could lose definitions.
The available revisions do not establish how the original files were damaged;
the missing definitions cannot be reconstructed from those revisions.
A read-only production audit on 2026-11-28 checked 34 active publications with
zero integrity findings. This historical receipt is not a guarantee about later edits.

## Included changes

1. Use the accepted publication overview for contribution lists, including
   published web apps and uncaptured legacy endpoints. Distinguish complete
   publication inventory from per-publication dependency coverage. Warn when an
   unknown caller could add another project; do not warn merely because a known
   caller's other dependencies are incomplete. Keep genuine partial results explicit.
2. Preserve used Node Library definitions in graph/folder copies, remapping ID
   collisions without overwriting destination definitions. Cross-project node
   copies and standalone graph exports contain concrete copy-time nodes. Reject
   invalid standalone imports before mutating the open project.
3. Validate reachable graph calls and library definitions when publishing an
   endpoint or selected web apps, and when activating captured endpoint history.
   Keep historical bindings fixed. Check current review tokens, identities,
   dependency selections and bundle scopes again at the existing commit boundary.
4. Keep validation off execution paths. Publication preparation has one active
   command, one waiter, a 30-second deadline and a bounded parser worker. Metadata
   leases end before artifact reads or parsing. Cancellation retains ownership
   until work settles. Access-only changes and unpublishing retain their existing paths.

## Explicitly deferred

Captured web-app releases and independent per-app history are agreed future work,
not part of the implemented change. See the
[deferred web-app capture scope](published-revision-history-plan.md#future-work-captured-web-apps-deferred).

Ordinary saves can still change a live Saved latest dependency. This patch does
not promise continuous dependency validity or repair previously damaged files.
It adds no policy table, database writer trigger, schema version, resource default,
or checks across every save, namespace, dataset or bundle mutation.

The complete broader implementation and its original plan are preserved locally
on branch codex/publication-integrity-full-20261129 at
bdd6d588e2761f9ac70ab25df5df57080fcf0fa8 (base 39bad60f).
It is an unqualified work-in-progress snapshot, not a release commit.
The Git-ignored .data/publication-integrity/focused-extraction directory contains
its source patch and extraction manifest. Private credentials are not in that snapshot.

The expensive cloud benchmark campaign is stopped; its disposable VMs and boot
disks were removed. Existing timing/memory evidence remains Git-ignored. Its
performance gate is unfinished and must not be reported as passed. Resuming
broad live-write enforcement needs a separate scope and qualification decision.

## Focused validation

Run the Core resolver and App clipboard/workspace tests, API publication/parser
suites, real PostgreSQL endpoint-release/reference suites, Web
publication-status tests, and headless editor/contribution Playwright cases.
Verify unchanged schema/resource defaults and no new execution-path imports.
Do not restart statistical benchmarks or use local timings as hosted evidence.
The filesystem results below are historical checks before storage retirement;
those serving suites have since been replaced by managed integration coverage.

Results on 2026-11-29: the 88-test focused API run passed; the updated managed
publication suite passed all 21 tests; artifact transport/parser checks passed
all 8 tests, and the new filesystem invalid-library rejection passed. Core (10),
App clipboard/workspace (36), and Web contribution/status (18) tests passed.
Both real PostgreSQL/MinIO suites passed, including unchanged warm-execution
storage-read assertions and captured restore/rollback safeguards. API/App and
publication UI type checks, API build, compiled parser smoke, repository/import,
CI/shard (25), test-style, formatting and documentation-link checks passed.

Six browser cases passed on the initial headless run. The Node Library case
failed because its fixture did not mock the evaluation bootstrap API and the
editor correctly stayed disabled. The fixture now uses the existing bootstrap
helper; its rerun passed with the original 180-second timeout. No product
readiness check or timeout was weakened. Failure artifacts and the final
verification receipt are retained in the Git-ignored focused-extraction folder.

These checks qualify this focused change locally. They do not establish hosted
latency under load, activate continuous Saved latest enforcement, or repair the
historically incomplete local files. No production data or configuration changed.

## Test review

The focused tests keep separate ownership boundaries: Core resolver semantics,
editor transfer commands, publication activation, real PostgreSQL selection and
locking, and browser persistence. Similar endpoint and filesystem assertions are
retained where they exercise different adapters. The broader enforcement tests
stay with the archived implementation, outside this patch's CI selection.

- The managed publication fixture owns one parser lease for the suite and releases
  it in the suite teardown. Each command still owns its inspection cache, and
  each test gets independent workflow/revision state. This avoids repeated parser
  startup without replacing real parsing with a mock.
- A shared endpoint/web-app matrix replaces duplicate stale-review tests. It
  checks all three review fields before artifact reads and writer locking. The
  common no-change assertion covers both database query helpers, endpoint routing
  changes and invalidation requests.
- Parser cancellation is tested after observing actual worker dispatch. A queued
  cancellation must never enter preparation; its slot can accept a replacement.
  Canceling active work must not release admission until that work settles. Held
  gates are released in finally blocks so an assertion failure cannot hang later
  cases. Direct parser probes use the existing 30-second preparation budget
  rather than uncancelable signals. Production deadlines and timeouts are unchanged.
- A malformed unselected web app and an unused broken graph do not block the
  valid selected app; selecting the malformed app rejects before publication.
- The browser import case checks a fresh save acknowledgement, complete saved
  graphs and the selected graph after invalid/canceled imports. An unchanged
  cached graph count alone is insufficient evidence of a safe import failure.
- The filesystem invalid-library fixture is built in memory and written once,
  removing a redundant write/read cycle without a test-style exception.

Review validation on 2026-11-29: all 21 managed publication cases, three parser
lifetime cases, the filesystem activation rejection, and the strengthened
headless graph-transfer case passed. API type checking, test-style checks and
documentation links passed. Unchanged production code and previously verified
suites match the recorded focused source hashes. The expensive benchmark
campaign remains stopped.

## Historical assessment before storage retirement (2026-11-29)

The remediation proposals in this section were superseded by storage retirement;
they are retained as investigation evidence, not open implementation tasks.

The focused change improves transfer preservation, contribution coverage and
managed/legacy activation checks, but the following gaps prevent treating the
whole publication-validation feature as complete:

1. **SQLite activation is not covered.** `local-metadata/sqlite-workflow-backend.ts`
   has separate endpoint and web-app publication methods. They do not use the new
   reachable-graph/library validation. A disposable-catalog probe reproduced this
   in both direct and serving-worker modes: both accepted a saved project with a
   missing library definition, published its endpoint and web app, and the
   published endpoint then failed with `Missing library node`. This weakness also
   exists in the baseline commit; the new protection has not closed it. Add
   SQLite-native preparation and commit-time revalidation without routing its
   immutable artifacts through legacy filesystem paths.
2. **Legacy publication repeats full workspace scans.** Each newly encountered
   dependency calls `findFilesystemProjectPathsByMetadataId`, which reads and
   deserializes every legacy project. A three-project probe with two lookups read
   all three files twice, including the unrelated project. These discovery reads
   are outside the selected-artifact byte budget and do not receive its abort
   signal. This adds unbounded workspace work to the legacy publication writer.
   Replace repeated discovery with bounded, request-owned identity lookup while
   preserving the identity and revision checks before committing. Managed
   publication does not use this filesystem path.

Probe scripts and SQLite receipts are retained under the Git-ignored
`.data/publication-integrity/` directory. No production code was changed by the
assessment. Existing build/test receipts were checked against current source
hashes; the two findings above are additional fresh checks, not failures hidden
by rerunning the earlier suites. Hosted latency and full control-side memory
headroom remain unqualified; the stopped benchmark campaign was not restarted.

## Storage retirement follow-up (2026-11-29)

The user subsequently retired SQLite and filesystem serving. The earlier findings
about SQLite activation and legacy publication scanning describe retired runtime
paths. They are resolved by removing those serving backends. Keep the isolated
old-format import readers and their integrity tests; use the
[retirement record](local-storage-retirement.md) for current delivery and validation
status. The Saved latest limitation and unknown historical data-loss cause remain
open; retiring storage backends does not close either one.
