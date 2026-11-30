# Project-tree HTTP route cleanup

Status — implemented and locally verified on 2026-11-30.
Baseline: `develop` at `00ff22999bee892252a2909f6395172f0d7a39ec`; the three
API route/facade files were unchanged since the original `fb5eaf0ff` review.

## Goal

Make every project-tree HTTP mutation show its actual serving path directly.
Preserve accepted operations, validation order, rejection responses, identity
checks, durable recovery and tree notifications while removing unreachable code.

The current serving contract is PostgreSQL and S3-compatible object storage in
every supported installation. Local development uses PostgreSQL and MinIO.
See [storage retirement](local-storage-retirement.md) and the
[namespace and structural mutation contract](project-bundles.md#namespace-mutation-contract-unreleased-schema-17).

## Baseline evidence and bounded scope

- `storage-backend.ts` defined `usesManagedNamespace()` as an unconditional
  `true`. Its consumers were the four creation handlers, the hosted Save As
  admission condition, and the four tree capability flags.
- Four routes retained direct-backend alternatives beneath that constant selector.
- Five routes retained mutation, notification and success-response code after
  `requireGuardedNamespaceMutations()`, which always throws 428.
- The direct backend API still has callers in managed fixtures, the hosted
  execution qualification server and tests. Its underlying catalog methods also
  support trusted internal operations and the guarded mutation owners.
- Six facade functions had no callers outside the obsolete branches. They are
  now removed; their names remain in step 4 for absence checks.

The behavior-preserving server refactor covers three files under
`packages/studio-server-api/src/`.

| File | Implemented edit |
| --- | --- |
| `routes/workflows/index.ts` | Direct guarded creation calls, five validated rejection handlers, import cleanup. |
| `routes/projects.ts` | Express the existing Save As admission condition using `saveIntent` alone. |
| `routes/workflows/storage-backend.ts` | Literal tree capabilities, remove the constant selector and unused facade exports, describe unconditional rejection with a `never` return type. |

The existing namespace, structural admission, catalog, transaction and receipt
owners continue to supply the implementation. Keep the current route
registrations and schemas in place. Four explicit creation handlers and five
small compatibility handlers are sufficient for this cleanup.
Do not introduce a route factory, replacement storage-mode abstraction or new
compatibility layer. Storage initialization, transactions, schemas and client
retry behavior remain unchanged. The final change also includes a separately
reproduced Save As path-lookup fix in `studio-server-web/io/HostedIOProvider.ts`,
documented under [Adjacent Save As path fix](#adjacent-save-as-path-fix). That fix
shares the existing path parser and preserves request bytes and receipt hashes.

## Route contracts to preserve

All paths below are relative to `/api/workflows`.

| Supported route | Existing structural command | Successful response |
| --- | --- | --- |
| `POST /folders` | `create-folder`, with `name` and `parentRelativePath` | 201 with `{ folder }` |
| `POST /projects` | `create-project`, with `name` and `parentRelativePath` taken from `folderRelativePath` | 201 with `{ project }` |
| `POST /projects/duplicate` | `copy-project`, with `relativePath` and `version` | 201 with `{ project }` |
| `POST /projects/upload` | `upload-project`, with `parentRelativePath`, `fileName` and `contents` | 201 with `{ project }` |

The five compatibility handlers remain registered as follows.

| Route | Existing request schema |
| --- | --- |
| `POST /move` | `moveSchema` |
| `PATCH /folders` | `renameFolderSchema` |
| `DELETE /folders` | `deleteFolderSchema` |
| `PATCH /projects` | `renameProjectSchema` |
| `DELETE /projects` | `pathOnlySchema` |

For an authenticated, valid request, each compatibility handler returns 428 with
the existing error message exactly.

```text
Refresh Rivet before changing project locations. Identity-guarded namespace mutations are required.
```

Preserve these less visible contracts as well.

1. The parent `/api` operator authorization and existing application middleware
   run before these route handlers. An unauthenticated call can return 403 before
   its request body is parsed.
2. Each route keeps its body parser, schema and middleware ordering. The timing
   middleware on `PATCH /folders` retains its position. Invalid JSON, unsupported
   media, schema errors and existing receive/body limits keep their current
   handling before the compatibility rejection.
3. `validateBody` replaces `req.body` with the parsed value. Creation commands
   continue to use those normalized fields. Omitted folder destinations resolve
   to the root, and omitted duplicate `version` resolves to `live`.
4. Creation schemas retain `mutation: structuralMutationSchema.optional()`.
   A malformed supplied envelope fails schema validation before intent checks.
   With otherwise valid input, `requireStructuralMutation` checks intent before
   reporting a missing envelope. Allowed namespace or bundle intent remains
   accepted, cross-site intent is rejected, and a missing envelope with allowed
   intent retains its existing 428 message.
   Receipt lookup has a different existing boundary: `/namespace/receipt`
   requires namespace intent before parsing JSON, even when creation accepted
   bundle intent. Do not unify or move those checks during this cleanup.
5. `POST /api/projects/save` keeps its default `saveIntent` of `save-as`.
   Save As requires structural admission. Explicit `in-place` saves retain their
   project/revision checks and use the existing content-save path. Supplied
   fields still pass through the existing save schema in either case, including
   a malformed supplied mutation on an in-place save.
6. The four tree capability fields retain their names and Boolean `true` values.
   Tree reads still acquire the same repository and return the existing sync
   state. The selector's removal introduces no new storage initialization.
7. Successful creation and namespace mutations notify through the current owner
   after the awaited mutation. Rejected requests do not issue a tree-change
   notification. Receipt recovery stays observational. Preserve the current
   notification behavior when a repeated admitted request returns an existing
   committed result.
8. Operation IDs, canonical command hashes, receipt response envelopes, expiry
   rules, lock order and artifact preparation keep their current owners. A lost
   acknowledgement is resolved through the current receipt lookup. An unknown
   result retains the existing explicit unknown-outcome behavior.

## Implementation sequence

### 1. Establish behavior checks before changing production code

Extend `src/tests/api-profile.test.ts` using its existing `startServer`, operator
headers, environment helpers and disposable PostgreSQL/MinIO fixture. This
already exercises `createApiApp` and the production error response boundary.
Run the new cases serially on one control-profile server. The existing profile
matrix already owns route exposure; do not multiply the new payload tables by
all four profiles or create another fixture/service layer.

Add a compact table for the five compatibility routes. For each route, send a
valid old-client payload against existing fixture items and assert the exact 428
error. Send a representative invalid schema payload for each route and assert
the current 400 result. Include one invalid-JSON case, one non-JSON body retaining
415, and one affected route in the existing malformed-body authorization check.
A syntactically valid nonexistent path must still receive 428 before a storage
lookup could return 404. Existing body-admission tests remain the owner of
large-body, stalled-body and reservation behavior.

For each creation route, check valid operation fields plus allowed intent and
missing admission: all four must return the current guarded-operation 428.
Exercise the shared intent/schema ordering once on a representative creation
route: missing intent, cross-site intent with a valid envelope, malformed
admission with intent, and malformed admission without intent. The last case
protects 400-before-403 precedence. Cover both accepted creation intent headers
across these checks and the successful cases; avoid repeating the entire shared
matrix for every route.

Use the managed fixture to compare the relevant folder/project identities,
revision pointers, stored revisions and receipt rows before and after rejected batches. Capture
the tree sync state around each batch as well. Finish fixture setup first, use
only this server's storage owner, and consume each response before the next
request. This establishes that denial leaves data and notifications untouched
without adding an SSE observer, sleep or production instrumentation. Close any
test-owned SQL pool and the server and dispose storage in `finally`; use the
existing fixture APIs to remove owned projects/publications without affecting
other cases in this shared suite.

Add focused checks for the selector's other consumers.

- A guarded duplicate request with omitted `version` produces the Saved latest
  content and the existing `{ project }` response envelope. Use a source whose
  published and saved drafts differ so the assertion distinguishes the versions.
- A creation request with omitted folder destination uses the library root.
- A Save As request with omitted `saveIntent` still requires admission, including
  its current header/error precedence. With valid destination admission, it
  creates a separate project and leaves the original publication unchanged.
  Explicit `in-place` saving succeeds using
  its existing identity/revision preconditions without structural intent and
  preserves publication state. A malformed supplied mutation still returns 400
  for an in-place save because the unchanged schema validates it first.
- A tree response contains the four current capability flags with Boolean values.

Reuse one successful creation/default case for HTTP recovery characterization.
Repeat the same admitted request once and assert the same returned identity and
stored result, with no duplicate item or receipt. Preserve the route's existing
notification on that successful replay. Read `/api/workflows/namespace/receipt`
using namespace intent and the SHA-256 of the shared `mutationRequestText`
encoding. Hash the normalized command, including the root `''` or default
`version: 'live'`, rather than inventing a test-only serialization. A committed
lookup returns its original result inside `{ state: 'committed', result }`;
the retained result includes the original `{ folder }`/`{ project }` envelope.
Compare it to the complete original response body. A changed hash returns 409
and a fresh operation ID returns
`{ state: 'unknown' }`. All lookups must leave rows and tree sync state unchanged;
unknown must never trigger a write. The existing browser journey supplies the
actual lost-response scenario, so do not add another transport-fault harness.

Reuse the existing fixture setup and cleanup. Keep these checks in the current
API test file, which is already in the standard API test manifest. First run them
against the unmodified production code and record the result. Any disagreement
must be resolved against the current route owner before extraction proceeds.

The existing browser tests already prove successful guarded folder/project
creation, upload and copy, plus recovery after their responses are lost. Reuse
them for final acceptance as described in step 5.

### 2. Make supported creation routes direct

In `routes/workflows/index.ts`, replace each of the four
`usesManagedNamespace() ? guarded : direct` expressions with the existing
`mutateStructuralWithBackend` call.

Keep the command shapes in the route table, the duplicate default
`version ?? 'live'`, `requireStructuralMutation(req.body.mutation, req)`, response wrappers,
201 status and notification placement. Remove the unused direct-helper imports.

### 3. Reduce the five compatibility handlers to their real behavior

Keep each route registration, body parser, schema validator and timing middleware.
Its `asyncHandler` body should call the existing shared rejection function only.
Remove the destructuring, backend writes, notifications and success responses
that followed it. The invalid-item-type branch in `/move` disappears with that
unreachable block, allowing its unused `badRequest` import to be removed.

Keep the shared rejection function's status and text. Give it the return type
`never` to express its actual control flow. A missing route would produce 404 and
lose the older-client refresh guidance, so registration remains part of the
compatibility contract.

### 4. Remove the selector and prune the verified unused facade exports

In `routes/projects.ts`, simplify the condition to `saveIntent === 'save-as'`.
Retain the existing schema defaults, parsed request fields and structural
mutation attachment. In `getWorkflowTree`, replace its four selector calls with
literal `true` values. Remove `usesManagedNamespace` and its imports after a
repository-wide search confirms every consumer has been updated.

Recheck references across runtime source, tests, maintenance, deployment scripts
and `.mts`/`.mjs` qualification tools. The six facade exports currently used only
by the obsolete route branches are the removal candidates.

- `createWorkflowFolderItemWithBackend`
- `renameWorkflowFolderItemWithBackend`
- `deleteWorkflowFolderItemWithBackend`
- `renameWorkflowProjectItemWithBackend`
- `duplicateWorkflowProjectItemWithBackend`
- `uploadWorkflowProjectItemWithBackend`

Delete these exports once their remaining references consist only of their own
definitions. Keep the used `createWorkflowProjectItemWithBackend`,
`deleteWorkflowProjectItemWithBackend` and `moveWorkflowItemWithBackend` exports.
Their known callers include `helpers/managed-workflow-suite-harness.ts`,
`helpers/workflow-async-server.mts`, `managed-storage-retirement.integration.ts`
and `scripts/hosted-isolation/qualification-server.ts`.

Retain the managed backend and repository/catalog methods themselves. Guarded
mutations and trusted internal tooling still rely on those owners. Browser API
helpers continue to handle the compatibility protocols they already support.

### 5. Validate the final source and user journeys

Run the API build and the focused API tests, including the pre-change behavior
checks. Run the existing managed-only storage smoke to exercise retained trusted
helpers, project saving, publication, execution, recording readback and deletion.

Use the repository Playwright runner for three existing journeys.

| Spec and selection | Behavior established |
| --- | --- |
| `hosted-subgraph-auth.spec.ts`, `structural authoring preserves real PostgreSQL/MinIO data` | The four supported authoring routes succeed through the browser. Losing a committed response recovers the original result and sends each modifying request once. |
| `hosted-subgraph-auth.spec.ts`, `moving a bundle reparents` | The old move route rejects, the guarded route moves the existing identities, and a lost reply recovers while editor drafts survive. |
| `hosted-save-as.spec.ts`, `hosted Save As opens a separate identity` | Save As creates a separate identity and the following in-place save updates that copy using the normal provider. |

Run the journeys with one browser worker and finish each owned fixture before
starting the next resource-heavy check. Use the hosted-web Vite development
server: the Save As journey imports source modules through `/@fs/` and cannot
run against a production preview. Select only its named journey; the same file
also contains four unrelated obsolete bundle-completion cases. Confirm the
selection with `--list` before executing. The existing timeouts and observation
windows remain the acceptance limits. Inspect any failure under
`artifacts/playwright/` before deciding whether code or the test environment
caused it.

If a final check differs from the characterized behavior, correct the cleanup
before continuing and rerun the affected gate. A fixture or environment failure
keeps its gate open with the failing step and artifacts recorded. Successful
unchanged checks can be reused. Broader catalog or protocol changes require a
separate assessment of their callers and behavior before expanding this diff.

Check the final import graph and API test manifest. Compare the final production
diff with the route table and preserved contracts above. Published endpoint and
web-app execution continue to use their current runtime paths; the diff should
add no request, storage read, artifact scan, timer or per-run admission operation
there. The selected browser checks also verify the existing mutation/recovery
request counts. This scope calls for code-path verification and focused
acceptance, with performance claims limited to measured evidence.
No endpoint benchmark, new CI job, Kubernetes rehearsal, migration or deployment
is needed for this route-only cleanup. Existing release qualification remains
required when the resulting changes are later released.

### 6. Update owning documentation and record completion

Update the namespace/structural section of `project-bundles.md` and the follow-up
record in `local-storage-retirement.md`. Add a short entry to
`refactor-history.md` when the implementation is verified. Describe supported
guarded HTTP writes, the five validated compatibility rejections and the retained
trusted internal APIs. Record the actual tests and outstanding failures here.

During any later commit preparation, read `ci-pre-push.local.md` when present and
apply entries relevant to the final diff. The earlier user-guide refresh is
already committed separately; do not reopen that work for this implementation.

## Verification commands

Run from the repository root. Use the repository's pinned Node and Yarn setup.
The API and browser fixtures require Docker for disposable PostgreSQL/MinIO.
Verify compiled workspace exports first and refresh their owning dependency
builds if they are stale. Run the API build before final browser verification.

```powershell
node .yarn/releases/yarn-4.17.1.cjs check:compiled-workspace-exports

# Baseline after adding characterization checks, before production edits.
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/api-profile.test.ts

# Final source, then focused behavior and retained internal APIs.
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run build
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/api-profile.test.ts src/tests/body-admission.test.ts src/tests/structural-receipts.test.ts src/tests/workflow-storage-services.test.ts
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:storage-managed

$env:PLAYWRIGHT_HEADLESS='1'
$env:PLAYWRIGHT_SLOW_MO='0'
$env:RIVET_API_TEST_RUNTIME='prebuilt'
# Bind PLAYWRIGHT_BASE_URL to a running hosted-web Vite development server.
# Verify two authoring/move cases and one Save As case before executing them.
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe hosted-subgraph-auth.spec.ts --workers=1 --grep 'structural authoring preserves|moving a bundle reparents' --list
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe hosted-save-as.spec.ts --workers=1 --grep 'hosted Save As opens a separate identity' --list
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe hosted-subgraph-auth.spec.ts --workers=1 --grep 'structural authoring preserves|moving a bundle reparents'
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe hosted-save-as.spec.ts --workers=1 --grep 'hosted Save As opens a separate identity'

node .yarn/releases/yarn-4.17.1.cjs check:file-tree
node deploy/studio-server/scripts/run-api-tests.mjs --check
node scripts/checks/check-doc-links.mjs
git diff --check
```

The pre-implementation review checked route schemas and middleware, structural
and receipt owners, all tracked facade callers, test-manifest membership and
browser journeys. It confirmed the three-file server scope. Documentation
links, whitespace and browser selection passed on 2026-11-30: the repository
runner selected exactly two authoring/move cases and one Save As case. Their
subsequent runtime results and the separately discovered client fix follow below.

## Implementation results

- Before editing production code, all 38 `api-profile.test.ts` cases passed,
  including the new PostgreSQL/MinIO route characterization. Its focused case
  took under one second once the shared fixture was ready.
- The four creation routes now call the existing guarded owner directly. Five
  compatibility handlers retain their original registration, parsing, schemas
  and 428 response. The constant selector and six unused facade exports are
  removed; trusted create/delete/move helpers remain.
- API compilation and all 90 focused API, body-admission, structural-receipt and
  storage-ownership tests passed after extraction. The managed storage smoke
  passed project save, publication, endpoint execution, recording readback and
  deletion against disposable PostgreSQL/MinIO.
- All three headless browser journeys passed against the compiled API:
  authoring/recovery (45.6 s), move (36.5 s), and Save As (33.7 s). They used one
  browser worker, the hosted-web Vite development server and existing deadlines.
- Import boundaries, the API test manifest, test-style rules, changed-file
  formatting, documentation links and whitespace checks passed. A supplementary
  lint comparison using the API's TypeScript project found no new diagnostics;
  the 33 pre-existing type-import/test-registration style diagnostics remain.
- The temporary dev server stopped, its port closed, and the disposable history
  and browser-test containers were removed by their existing owners. Evidence is
  retained in Git-ignored `artifacts/project-tree-routes-*-20261130.log` files.
- The implementation corrected a plan detail before extraction: stored receipt
  results include the `{ folder }`/`{ project }` wrapper, and the new HTTP check
  preserves that exact response shape.
- No SQL, schema, execution path, pool ownership, timeout or observation window
  changed. Hosted release qualification remains a separate release-time gate.

### Follow-up code review

The production diff still follows the characterized paths; no additional
production defect was found. The existing HTTP fixture was strengthened in two
places: rejection snapshots now include stored revisions and more project
metadata, and an admitted request with omitted `saveIntent` proves successful
Save As creates a new identity without changing the original project or its
publication. Both checks reuse the same server and fixture.

All 38 updated API-profile cases passed, and the API TypeScript check passed.
The preceding 90-test run, managed storage smoke and three browser journeys
remain applicable to the unchanged production code. Review-only test changes
add no UI or runtime behavior.

### Adjacent Save As path fix

The adjacent audit checked client request capture, recovery envelopes, expired
receipts and namespace source/destination fences. It reproduced one separate
defect in `HostedIOProvider`: the API accepts normalized relative paths, but the
client's manual prefix slicing did not normalize backslashes or whitespace
before selecting destination guards. Saving into an existing nested folder with
such a path returned 409, incorrectly reporting that the folder chain changed.

The provider now uses `getManagedWorkflowRelativePathFromVirtualPath` for that
lookup. It keeps the original path in the submitted request and receipt hash;
source/destination identity checks and no-retry behavior remain unchanged. This
small provider correction is separate from the three-file server route cleanup.

The existing Save As browser journey failed before the fix and passed afterward
(37.5 s), including lost-response recovery with one lookup and no repeated write.
Its original root Save As and subsequent in-place save checks still pass. The
34 existing client recovery/revision-tracker tests also passed. No endpoint
execution or deployment code changed.

### Test maintenance review

The structural-upload recovery checks now share the existing asynchronous
capture test: it verifies the original write, exact recovered envelope, frozen
headers/URL, digest-only lookup and absence of project contents in that lookup.
The separate overlapping upload-recovery test was removed. The API contract
test reuses its post-save snapshot instead of reading the same four tables
twice consecutively. The Save As browser journey also checks the exact final
tab count, alongside its existing one-write and one-receipt assertions.

HTTP, client-unit and browser cases remain separate because they protect
different boundaries. Historical receipt-hash vectors and compatibility
identity cases remain relevant to retained receipts and older fixture/bridge
inputs; they are not tests for retired filesystem serving. The reviewed API
suite passed all 90 cases, and the client suites passed 33 after consolidation.
The strengthened Save As browser journey also passed (37.5 s) with the original
timeouts. Its temporary server and disposable storage completed normal cleanup.

The API and client unit files run in their maintained CI suites, and the
authoring/move journeys belong to the editor CI selection. `hosted-save-as.spec.ts`
requires a source Vite host and is not selected by the standard preview-based
editor CI configuration. Run it explicitly with the command above when changing
this provider path; its recorded local pass is a separate validation gate.

## Completion criteria

- [x] Route characterization passes against the original production code.
- [x] Four supported creation routes directly call the current guarded owner.
- [x] Five compatibility routes preserve parsing, validation, middleware and 428 guidance.
- [x] Tree capabilities and Save As defaults/admission retain their behavior.
- [x] The constant selector and verified unused facade exports are removed.
- [x] Trusted internal helpers remain usable by their existing callers.
- [x] Rejected requests preserve data and tree notification state.
- [x] Successful writes retain their responses, identities and notifications.
- [x] Repeated admission and read-only receipt lookup preserve the original result and notification rules.
- [x] Lost acknowledgements recover the exact committed result without another modifying request.
- [x] API build, focused API tests, managed smoke and the three browser journeys pass.
- [x] Import, test-manifest, documentation-link and diff checks pass.
- [x] Owning developer documentation and this plan record the verified final state.
