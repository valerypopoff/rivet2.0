# Project-tree HTTP route cleanup

Status — proposed implementation plan, reviewed on 2026-11-30 against
`develop` at `fb5eaf0ffd476a03605413bf1cb2ca7366ceedc6`.

## Goal

Make every project-tree HTTP mutation show its actual serving path directly.
Preserve accepted operations, validation order, rejection responses, identity
checks, durable recovery and tree notifications while removing unreachable code.

The current serving contract is PostgreSQL and S3-compatible object storage in
every supported installation. Local development uses PostgreSQL and MinIO.
See [storage retirement](local-storage-retirement.md) and the
[namespace and structural mutation contract](project-bundles.md#namespace-mutation-contract-unreleased-schema-17).

## Evidence and bounded scope

- `storage-backend.ts` defines `usesManagedNamespace()` as an unconditional
  `true`. Its consumers are the four creation handlers, the hosted Save As
  admission condition, and the four tree capability flags.
- Four routes retain direct-backend alternatives beneath that constant selector.
- Five routes retain mutation, notification and success-response code after
  `requireGuardedNamespaceMutations()`, which always throws 428.
- The direct backend API still has callers in managed fixtures, the hosted
  execution qualification server and tests. Its underlying catalog methods also
  support trusted internal operations and the guarded mutation owners.
- After the route cleanup, six facade functions have no remaining tracked
  consumers. Their names are listed in step 4 for a fresh reference check.

Production edits belong in three files under `packages/studio-server-api/src/`.

| File | Intended edit |
| --- | --- |
| `routes/workflows/index.ts` | Direct guarded creation calls, five validated rejection handlers, import cleanup. |
| `routes/projects.ts` | Express the existing Save As admission condition using `saveIntent` alone. |
| `routes/workflows/storage-backend.ts` | Literal tree capabilities, remove the constant selector and unused facade exports, describe unconditional rejection with a `never` return type. |

The existing namespace, structural admission, catalog, transaction and receipt
owners continue to supply the implementation. Keep the current route
registrations and schemas in place. Four explicit creation handlers and five
small compatibility handlers are sufficient for this cleanup.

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
5. `POST /api/projects/save` keeps its default `saveIntent` of `save-as`.
   Save As requires structural admission. Explicit `in-place` saves retain their
   project/revision checks and use the existing content-save path. Supplied
   fields still pass through the existing save schema in either case.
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

Add a compact table for the five compatibility routes. For each route, send a
valid old-client payload against existing fixture items and assert the exact 428
error. Send a representative invalid schema payload for each route and assert
the current 400 result. Include one shared-parser case with invalid JSON and one
authorization case using a malformed body. Existing body-admission tests remain
the owner of large-body, stalled-body and reservation behavior.

For the four creation routes, add a small rejection table with valid operation
fields covering allowed intent plus missing admission, missing intent, cross-site
intent, and a malformed supplied admission. Include a combined malformed-envelope
and missing-intent case to protect the existing 400-before-403 precedence. Cover
both accepted intent-header names across the success and rejection cases without
building a full cross-product of every field and header.

Use the managed fixture to compare the relevant folder/project identities,
revision pointers and receipt rows before and after rejected batches. Capture
the tree sync revision around the batch as well. Fixture setup should finish
before those observations, and each request/response must settle before the
next one. The assertions establish that denial leaves stored data and tree
notifications untouched.

Add focused checks for the selector's other consumers.

- A guarded duplicate request with omitted `version` produces the Saved latest
  content and the existing `{ project }` response envelope. Use a source whose
  published and saved drafts differ so the assertion distinguishes the versions.
- A creation request with omitted folder destination uses the library root.
- A Save As request with omitted `saveIntent` still requires admission, including
  its current header/error precedence. Explicit `in-place` saving succeeds using
  its existing identity/revision preconditions and preserves publication state.
- A tree response contains the four current capability flags with Boolean values.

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
| `hosted-save-as.spec.ts` | Save As creates a separate identity and the following in-place save updates that copy using the normal provider. |

Run the journeys with one browser worker and finish each owned fixture before
starting the next resource-heavy check. The existing timeouts and observation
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

### 6. Update owning documentation and record completion

Update the namespace/structural section of `project-bundles.md` and the follow-up
record in `local-storage-retirement.md`. Add a short entry to
`refactor-history.md` when the implementation is verified. Describe supported
guarded HTTP writes, the five validated compatibility rejections and the retained
trusted internal APIs. Record the actual tests and outstanding failures here.

During any later commit preparation, read `ci-pre-push.local.md` when present and
apply entries relevant to the final diff. Keep the existing user-documentation
edits independently reviewable in the working tree.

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
# Bind PLAYWRIGHT_BASE_URL to the current hosted-web development URL.
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe hosted-subgraph-auth.spec.ts --workers=1 --grep 'structural authoring preserves|moving a bundle reparents'
node .yarn/releases/yarn-4.17.1.cjs studio-server:ui:observe hosted-save-as.spec.ts --workers=1

node .yarn/releases/yarn-4.17.1.cjs check:file-tree
node deploy/studio-server/scripts/run-api-tests.mjs --check
node scripts/checks/check-doc-links.mjs
git diff --check
```

Plan review on 2026-11-30 verified local documentation links and whitespace.
The runtime, browser and build commands above are pending implementation gates.

## Completion criteria

- [ ] Route characterization passes against the original production code.
- [ ] Four supported creation routes directly call the current guarded owner.
- [ ] Five compatibility routes preserve parsing, validation, middleware and 428 guidance.
- [ ] Tree capabilities and Save As defaults/admission retain their behavior.
- [ ] The constant selector and verified unused facade exports are removed.
- [ ] Trusted internal helpers remain usable by their existing callers.
- [ ] Rejected requests preserve data and tree notification state.
- [ ] Successful writes retain their responses, identities and notifications.
- [ ] Lost acknowledgements recover the exact committed result with existing retry rules.
- [ ] API build, focused API tests, managed smoke and the three browser journeys pass.
- [ ] Import, test-manifest, documentation-link and diff checks pass.
- [ ] Owning developer documentation and this plan record the verified final state.
