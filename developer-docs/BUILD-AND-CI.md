# Build, CI, and Release

> Detailed reference for the current build and release workflows.

## Toolchain

### Node and Yarn

Repo-level toolchain expectations:

- Node `22.21.1` via Volta
- root `packageManager`: `yarn@4.17.1`
- Plug'n'Play enabled

Workspace manifests, Volta metadata, shared CI setup defaults, and Tauri commands all use
the same Node `22.21.1` / Yarn `4.17.1` toolchain. Keep those declarations
aligned so a package-local command cannot silently select a different Yarn
runtime. Node `22.22.3` currently regresses synchronous CommonJS loading under
Yarn Plug'n'Play's ESM loader on Linux, which breaks both `tsx` tests and the
Docusaurus build; do not advance this pin without rerunning those CI gates.

Studio Server verification and managed release jobs explicitly override the
shared setup to Node `24`. Validate server changes on that runtime as well;
the default workspace pin is not the server CI runtime.

Release Rivet selects the repository's checksum-verified Helm pin with
`yarn studio-server:setup:k8s-tools --github-env` in both provider jobs, before
Google authentication. This writes the absolute `RIVET_K8S_HELM_BIN` override
after checking the installed version, so an Ubuntu runner's preinstalled Helm
cannot change deployment command semantics. Keep the staging-host and production
steps together; the ordinary local setup command retains its existing PATH/override behavior.

### Rust

Required for:

- Tauri desktop builds
- release pipelines that package the app

On Windows, Tauri's Rust build also needs Visual Studio Build Tools with the
Windows SDK resource compiler (`RC.EXE`) on `PATH`. If `yarn dev` reaches
`failed to run custom build command` and `Are you sure you have RC.EXE in your
$PATH?`, install the Desktop development with C++ workload/Windows SDK or run
the command from Developer PowerShell for Visual Studio.

## Root Scripts

Current root scripts from `package.json`:

```bash
yarn dev
yarn build
yarn build:all
yarn build:runtime
yarn build:hosted-web-deps
yarn build:executor-runtime
yarn build:npm-public
yarn build:packages:local
yarn sync:desktop-version
yarn verify:desktop-version
yarn test
yarn test:all
yarn test:core
yarn test:node
yarn test:evaluations
yarn test:app
yarn test:app-executor
yarn test:cli
yarn test:docs
yarn test:style
yarn security:audit
yarn bench:build-timing
yarn lint
yarn prettier:fix
yarn publish
```

### `yarn dev`

Runs:

1. `yarn workspace @valerypopoff/rivet-app run dev`

That app dev script performs a Windows-only cleanup of stale copied `app-executor.exe` sidecars, then launches `tauri dev`. The Tauri dev command itself runs the pinned root Yarn 4 binary through `beforeDevCommand` to execute `prepare:tauri` and `start`, so the Node sidecar is rebuilt before the desktop app starts without depending on a global/corepack Yarn version. The app-executor bundle resolves `@valerypopoff/rivet2-core` and `@valerypopoff/rivet2-node` directly to their local source entrypoints, so `yarn dev` picks up current execution-engine changes without requiring a separate core/node package build first.

### `yarn build`

Runs builds in fixed order:

1. core
2. node
3. app-executor
4. evaluations
5. app
6. cli

### `yarn build:all`

Alias for `yarn build`.

### Wrapper-facing minimal build scripts

Hosted wrappers and Docker image builds should use these stable root scripts
instead of knowing Rivet's internal workspace order:

- `yarn build:runtime`: builds `@valerypopoff/rivet2-core` and
  `@valerypopoff/rivet2-node`. This is the API endpoint runtime set.
- `yarn build:hosted-web-deps`: builds `@valerypopoff/rivet2-core` and
  `@valerypopoff/rivet2-evaluations`. This is the hosted web/editor dependency set; the
  app source is still consumed from `packages/app/src`.
- `yarn build:executor-runtime`: builds `@valerypopoff/rivet2-core`,
  `@valerypopoff/rivet2-node`, and `@valerypopoff/rivet-app-executor`.
- `yarn build:npm-public`: builds the public npm publish set: core, node,
  Evaluations, and CLI.

These scripts intentionally do not build docs, tests, the desktop app, or the
CLI unless that package is part of the named target.

The source-only production-cutover verification lane runs the pod-local backend
retirement coordinator and supervisor subprocess regressions. The build-backed
Studio Server editor lane runs `studio-server:verify:executor-retirement` only
after restoring and verifying same-commit Core/Node exports. The root server test
command also runs it after the build. This real subprocess test must not run in
the lightweight repository-contract lane, where compiled exports do not exist.
The Node debugger lane tests admission racing async
authorization and preserves authorization on accepted sockets while retiring.
These tests do not deploy or restart a Kubernetes installation; a passing local
retirement test is not a mixed-version zero-downtime upgrade certificate. See
[HA acceptance gates](./studio-server/ha-rolling-upgrades.md).

The image release's disposable Kind job also runs the integrated HA workload
certificate. It fetches the candidate's exact immutable predecessor manifest,
uses mixed-version qualification only when that predecessor has HA evidence,
and otherwise records bootstrap-only qualification. Sustained traffic,
two-ready-backend observations, editor resumption, debugger mesh controls,
accepted hosted Evaluations, early-output recording completion, shared export
downloads and exact UID-fenced replacements must all pass. The resulting
`ha-evidence.json` is required by that job and consumed during manifest promotion;
missing/partial evidence cannot silently enable rolling production upgrades.
An uncommitted local image rehearsal is runtime evidence, not a source-bound
production certificate. It never authorizes changing GCP by itself.

### `yarn bench:build-timing`

Runs `node scripts/measure-build-phases.mjs`, which measures Yarn install,
core build, node build, Evaluations build, app-executor build, and app build. Use
`--skip-install` to measure build-only phases and `--skip-app` when a hosted
wrapper does not need the browser app build. This is a build-time diagnostic,
not a graph-runtime benchmark.

### `yarn sync:desktop-version`

Runs:

- `node scripts/sync-desktop-version.mjs`

This reads `packages/app/package.json` and writes the matching desktop version
to Tauri and Cargo metadata:

- `packages/app/src-tauri/tauri.conf.json` `package.version`
- `packages/app/src-tauri/Cargo.toml` `[package].version`
- the app package entry in `packages/app/src-tauri/Cargo.lock`

The app package manifest is the source of truth. Tauri uses
`tauri.conf.json` `package.version` for installer filenames, so this sync is
what makes Windows bundle names follow `packages/app/package.json`. On Windows,
the sync retries a small set of transient write errors because Tauri or Rust
tooling can briefly hold `Cargo.toml` open during a development restart. A
persistent failure still surfaces normally; close the process holding the file
and rerun the command rather than manually editing generated metadata.

### `yarn verify:desktop-version`

Runs:

- `node scripts/sync-desktop-version.mjs --check`

This verifies the same metadata without writing files.

### `yarn test`

Runs the default runtime/package test matrix:

- `yarn workspace @valerypopoff/rivet2-core run test`
- `yarn workspace @valerypopoff/rivet2-node run test`
- `yarn workspace @valerypopoff/rivet2-evaluations run test`
- `yarn test:app` (Core ESM prerequisite, explicit bounded TS/TSX test batches)
- `yarn workspace @valerypopoff/rivet-app-executor run test`
- `yarn workspace @valerypopoff/rivet2-cli run test`

This intentionally includes app-executor tests because the Node executor sidecar
owns worker/code-runner behavior used by the desktop and hosted app runtime.
Packages without a `test` script are not included.

#### Test Guardrails

Both root `test:style` and the early local/CI source gate run the shared
`scripts/ci/verify-repository-policy.mjs` command. Its policy list is defined once
in `scripts/ci/repository-policy.mjs`; failures stop the list immediately. New
cheap repository checks belong there, not in a root-only command chain.
Build-dependent checks remain in root `test:style`. Complete that command before
runtime tests which consume Core output, because its asset checks rebuild Core.
The shared check must be the first command in an unmasked `&&` chain. An
independent regression lists every required policy so dropping an entry from
the shared list cannot silently remove coverage from both callers. Commands
use the existing owned-process runner, with a two-minute total allowance and
a one-minute per-command cap, inside the unchanged outer validation limits.

The source-read guard uses the installed TypeScript parser (run it through Yarn).
It ignores source-code examples in strings/comments, recognizes filesystem-read
aliases/computed calls and follows local test-support modules. A fixture-read
annotation is not authorization to inspect a known implementation path. The
existing repo-contract helper has a frozen legacy consumer set; new tests cannot
inherit that debt. This is a bounded static authoring guard, not a general-purpose
JavaScript data-flow or filesystem security boundary.
Fixture annotations apply only to reads in their own file; they do not authorize
helper reads. A direct legacy test allowance also cannot authorize a new helper.
Compiler fault tests must use test-owned compiler inputs; keep an independent
positive check against actual implementation/declaration roots. Do not move
source reads into a helper or add an exemption to disguise implementation-text
assertions. Require the expected diagnostic at the intentionally faulty input.
Negative compiler cases isolate imports to their owned inputs and the compiler's
standard library; missing test dependencies cannot fall back to repository files.


When adding or cleaning tests, use behavior-level tests at the owning helper, domain model, runtime API, or rendered-component seam. New tests that read production `.ts` or `.tsx` files and assert exact source text fail `yarn test:style`; do not grow the migration allowlist to make a new test pass. The App's former TSX/CSS source-text queue has been removed: output paging and sidebar behavior now have pure presentation tests plus narrow hosted-browser coverage. Each remaining static owner guard must name an irreducibly static contract and avoid duplicating behavior already covered by owner tests. When a browser test can observe a visual contract through computed style, geometry, or interaction, use that test and remove the matching CSS-source assertion; source formatting must not become an accidental product contract.
When a retained source-shape guard covers a formatted expression or call, match the required semantic arguments while allowing normal whitespace and multiline formatting; do not make Prettier-compatible layout changes fail the suite.
`packages/app-executor/bin/executorHost.test.mts` is an approved static-entrypoint guard: importing its startup path would bind the executor socket server, so it verifies the host/standalone bootstrap boundary from source. Keep that one exception listed in `scripts/checks/source-reading-test-allowlist.mjs`; migrate any other test to an observable helper instead. A test that must parse a checked-in serialized fixture or published documentation asset, rather than implementation source, may use one local `// test-style: fixture-read: <reason>` comment. That exception is not for TSX, CSS, imports, or source ordering assertions.

Graph Builder evaluation manifest hashes canonicalize text asset line endings to LF before hashing. This keeps the checked manifest identical across Windows CRLF and Linux LF checkouts; do not replace the canonical digest with a raw-byte digest.

Use table-driven cases when many inputs share the same setup. Keep fixtures local unless at least three nearby tests need the same builder. Keep characterization tests broad but few, and avoid asserting entire large objects when a minimal observable subset proves the same behavior. Test names should describe behavior rather than implementation details.

When consolidating, retain scenario names and independent expected results; check
representative faults before and after. Shared fixtures must preserve absent fields
and keep valid configuration opt-in. Reuse existing assertion helpers first.

Avoid `as any` unless the test intentionally models malformed caller input or a boundary that TypeScript normally protects. Do not commit `.only`. Skipped tests need a nearby comment explaining why they are skipped and what condition lets the skip be removed.

For app graph-editing tests, prefer the shared builders in [`packages/app/src/domain/graphEditing/testGraphBuilders.ts`](../packages/app/src/domain/graphEditing/testGraphBuilders.ts) for common minimal `ChartNode`, `NodeGraph`, `Project`, and connection fixtures. Keep scenario-specific wrappers local when they clarify the port defaults or graph names being asserted.

When splitting large mixed-owner test files, keep the split mechanical first: move assertions unchanged, put shared fake runtime or fixture setup in a nearby `*.testUtils.ts` file, and keep existing focused owner tests under their current filenames. Do not reuse a filename that already owns a narrower helper contract. Shared test utilities should expose setup hooks explicitly instead of registering `beforeEach` / `afterEach` as an import side effect.

When de-duplicating overlap between owner tests and composed-path tests, keep the detailed edge cases at the owner module and retain one broad wiring smoke for the composed path. Do not delete compatibility or characterization coverage just because another test reaches the same final value; public API, recorder, debugger, and app-visible surfaces are separate contracts.

Check enrollment before adding or removing coverage. App discovery scans
`packages/app/src`, not `packages/app/tests`. Reuse the real configuration load in
`scripts/checks/vite-core-source-aliases.test.mts` for Vite contracts, including
browser-only stubs and Node package resolution outside the browser.

Use controlled time for debounce/TTL tests; mock `Date` with `setTimeout`. Check
the deadline from the last edit and assert an explicit flush both before advancing
time and afterward to catch delayed duplicates. Share repeated backend fixtures
and combine overlapping cases that exercise the same transition. For async races,
wait for readiness, observe all promises and bound or clear any deadline.

For provider-tool wiring, mock transport and assert the outgoing tool identifiers,
their absence when disabled and the destination host. Cover each switch alone,
both/neither and foreign-provider switches. Avoid duplicating those checks against
internal SDK objects. Require the intended HTTP failure, not just any rejection.

Keep fake runtime-package fixtures outside the Yarn PnP checkout: repository-local
`TEMP`/`TMP` makes PnP treat their `node_modules` as undeclared dependencies. Use
normal temp and required native-process permissions; report access failures
separately rather than weakening assertions.

File counts, source scans and a passing unit selection do not establish complete
qualification. Retain separately owned browser, native, container and release
gates, with explicit fixture requirements for opt-in tests.

### `yarn test:all`

Alias for `yarn test`.

### Focused Test And Validation Scripts

Focused root scripts cover workspace test suites plus repository-level checks:

- `yarn test:core`: `@valerypopoff/rivet2-core`
- `yarn test:node`: `@valerypopoff/rivet2-node`
- `yarn test:evaluations`: `@valerypopoff/rivet2-evaluations`
- `yarn test:app`: App suite through `scripts/ci/run-app-tests.mjs`, including TSX component tests
- `yarn test:app-executor`: `@valerypopoff/rivet-app-executor`
- `yarn test:cli`: `@valerypopoff/rivet2-cli`
- `yarn test:docs`: docs workspace typecheck (`tsc --noEmit`)
- `yarn test:style`: repository-level test and documentation-link guardrails

Docs typecheck is not part of `yarn test`; CI runs `yarn test:docs` as a
separate step so runtime/package tests and documentation validation stay
visibly distinct. The docs typecheck is non-emitting so it cannot leave
generated JavaScript beside Docusaurus source files during CI or local cleanup.
`yarn workspace docs build` is the production-level docs check: it generates
the Pages bundle, the content-hashed offline search
index, and the embedded promo entry. Its `check:search-bundle` step requires a
nonempty root-routed index and the generated full-results page. When changing
documentation search, build the site and exercise the navbar field,
`Ctrl+K`/`Cmd+K`, keyboard result selection, and a narrow viewport against
`docusaurus serve`; a static config check alone cannot validate that the
generated index and client UI agree.
The embedded promo uses the shared `createRivetCoreSourceAliases(...)` map from
`packages/app/scripts/vite-core-source-aliases.ts`. Both desktop/promo and hosted
browser builds install that helper and consume every public Core entrypoint from
workspace source, so a clean runner does not depend on generated
`packages/core/dist` files. The helper intentionally lives in the App TypeScript
project's existing `scripts` scope: composite builds validate it without pulling
the root `vite.config.ts` into the browser project. The app test suite compares
the map with Core's package exports; adding or renaming a Core subpath must update
the shared map before CI can pass. The repository `test:style` gate also loads
both production Vite configurations and verifies that each one installs every
shared alias; this guards against a warm local `dist` tree masking a disconnected
configuration. The App lint gate covers the shared helper even though it lives
outside `src`.
`yarn docs dev` primes a disposable search snapshot before starting live reload,
because the local-search plug-in otherwise generates its index only after a
build and disables its browser worker in development bundles. The launcher uses
its explicit development flag to preserve the promo static root while compiling
the search client in production mode. Restart it after changing searchable
documentation so its development snapshot remains current.

Before committing or pushing, run the exact aggregate gates `yarn test:style`,
`yarn build`, `yarn lint`, `yarn test`, `yarn test:docs`,
`yarn prettier:check`, and `yarn check:pnp:fresh`. Focused package builds are
useful for fast feedback but are not substitutes for the root `yarn build`:
composite project-boundary failures can appear only when the full workspace is
compiled in CI order. A passing `yarn test` does not cover the other gates or
the Studio Server API/web suites. Finish `test:style` before starting runtime
tests in the same checkout: its authoring checks rebuild Core's ESM output,
which consumers must not import while it is being replaced. After changing a
hosted editor seam, run the full API suite as well as the focused owner tests,
after building its workspace dependencies. The API suite still contains legacy
integration guards that can become stale when a caller changes without changing
its observable behavior.

On PowerShell, run each native command separately and inspect its exit code.
If grouping checks in a script, stop immediately after a failure:

```powershell
foreach ($ciCheck in @('test:style', 'build', 'lint', 'test', 'test:docs', 'prettier:check', 'check:pnp:fresh')) {
  node .yarn/releases/yarn-4.17.1.cjs $ciCheck
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
```

PowerShell's final status can otherwise describe only the last command, hiding
an earlier failure. The style guard deliberately prints its migration queue
after reporting an error; that output is not a success signal. The aggregate
GitHub `build` and `verify` jobs fail when a required upstream job fails, so
fix and rerun that upstream gate rather than relaxing the aggregate condition.

Studio Server changes also require `yarn studio-server:build`: the shared
`yarn build` command does not compile the server packages. API compilation
includes its TypeScript tests. A passing `tsx --test` invocation does not
type-check them; `.mjs` helpers statically imported by these tests need a
colocated `.d.mts` declaration. Keep the declaration with the helper in the
same commit. Wait for every command's final exit code before reporting success.

Standalone Studio Server verification considers deletions, both paths of a
rename and changes to the checked-in Yarn runtime. Moving a deployment file
out of the deployment tree still requires verification. The public `verify`
check accepts skipped work only when classification succeeds and explicitly
marks the change irrelevant. Build Images uses its own push path filters.
Every image build requires full verification and Kind evidence.

The root App runner builds Core's ESM prerequisite locally (or validates the
same-commit artifact in CI), then explicitly executes every discovered TS/TSX
test in batches of at most 32 files. Calling the App workspace's `test` directly
relies on runtime-dependent implicit discovery instead. Keep discovery internal
to the runner: expanding the app's full test list exceeds the Windows command-line
limit before tests can start. CI passes `--shard-index <zero-based-index>
--shard-count 4` to the root script, which sorts all supported test suffixes and
launches only that subset, in the same bounded batches, through direct Node child
processes. Every test belongs to exactly one deterministic shard. Use
the App workspace's `test:files` for a small explicit set, not one expanded
full-suite shell glob. Both App test commands preload
`packages/app/scripts/register-test-browser-assets.mjs`, which supplies Node-only
stand-ins for Vite-managed asset imports and the browser-oriented component
entry points whose CommonJS shape Node exposes differently from Vite. Its
regression test exercises both local assets and real Yarn PnP package imports.
The preload registers asynchronous resolve/load hooks and delegates every
non-browser module unchanged. Keep it asynchronous: Node 22 patch releases
have differed in how chained synchronous hooks represent native CommonJS
sources, and manufacturing source bytes changes CommonJS `require()` behavior
under Yarn PnP.
Keep that preload test-only; application builds and runtime imports must
continue through Vite's real asset pipeline.

### `yarn test:style`

Runs repository checks for test style, documentation links, the checked Graph
Builder policy project, compact generated Graph Builder node specifications,
the legacy Graph Creator rollback boundary, rich-text sinks, AI
runtime boundaries, desktop shell policy, low-level editor boundaries, tracked
Yarn PnP install state, and generated web-app client freshness.
The web-app freshness check runs through the Node workspace's
`check:web-app-client` script so both generation and verification resolve the same
package-owned `esbuild` dependency. The generator uses `createRequire(...)` for
that dependency for the same Yarn PnP ESM-loader compatibility reason as the Core
CJS and app-executor bundlers.
Freshness ignores only physical CRLF-versus-LF differences caused by Windows Git
checkouts. Escaped newlines in the embedded JavaScript, source changes, whitespace
and missing output still fail; `web-app-client-freshness.test.mjs` covers this
boundary. Generation itself continues emitting the same canonical artifact.
The test-style script fails when `test.only`, `it.only`, `describe.only`,
`suite.only`, or `context.only` calls are present in tracked or untracked
non-ignored test files. Source-reading candidates are controlled by the explicit shrinking
allowlist in `source-reading-test-allowlist.mjs`: a new candidate fails, and removing one
requires removing its stale allowlist entry. The lexical candidate check intentionally also
catches direct filesystem reads. A serialized fixture or published documentation-asset test
must carry the narrow `test-style: fixture-read` comment described above; it does not permit
production-source assertions. `.skip` is
reported for review rather than rejected by this checker. A reported skipped test
is not execution evidence. Do not interpret the report-only policy as meaning
that output pruning is parked: Skip unused outputs has active per-node coverage.

Test-owned generated artifacts, such as temporary SQLite journals and damaged
JSON markers used to verify byte preservation, also require the fixture-read
annotation. Review every filesystem read in an annotated file: the exception
does not authorize mixed production-source assertions. Run the root
`yarn test:style` gate before committing test changes; the narrower
`yarn studio-server:verify:test-style` check validates Studio Server suite
ownership and conventions but does not replace the filesystem-read policy.

The Studio Server monorepo import added its existing source-contract tests to this
same shrinking baseline. They are migration debt, not precedent for new static tests;
remove each entry when its contract moves behind an observable owner seam.

### CI test ownership and reliability

Keep one behavioral owner for each invariant, with a small number of integration
checks proving that owners are wired together. The package unit suites own engine,
editor-state, protocol and persistence behavior; Studio Server API shards own route
and storage integration; the headless editor lane owns rendered interactions.
Deployment/image rehearsals and desktop packaging cover different runtime/platform
boundaries and are not substitutes for, or duplicates of, those unit suites.
Do not remove security, migration fault injection, rollback, restored-copy or
same-commit image promotion gates merely to reduce the assertion count.

The October 2026 cleanup replaces font/CSS/TSX source assertions with one isolated
dashboard browser contract in `hosted-dashboard-contracts.spec.ts`. It renders all
seven dashboard dialogs, checks their shared theme and editor font registration,
and exercises the project-health tab using the project's metadata identity.
The four node-editor ownership scenarios now exercise focused and unfocused
switches in the same workspace, using distinct edit markers; library ownership,
invalid drafts and lifecycle races remain separate. This removes repeated app
startup without losing those boundaries.
The migration ledger retains the original imported test blobs and records the
new browser contract as their reviewed current successor. Retiring an imported
test must not leave a missing destination in repository verification.

The editor CI lane previews the built frontend already restored from its
same-commit build artifact. It does not launch an HMR source server or rebuild
the app in each consumer job. Besides checking the shipped bundle, this bounds
browser module requests and avoids local socket exhaustion from many isolated
contexts fetching thousands of development modules. For a local CI-equivalent
run, build the web workspace first; interactive observations can still use Vite
development mode. No automatic retry hides a failed asset request.

Web-app mounting and reconnect tests use a bounded state waiter for actual DOM
and protocol state, rather than fixed iteration counts or sleeps for presumed
completion. Negative reconnect and backoff deadlines use Node's mock
timers after initial DOM mounting; they advance to both sides of each deadline.
Sidebar icon/label alignment is sampled atomically in one browser turn and polled
against the same half-line tolerance; separate geometry calls can straddle font
loading or folder layout and falsely report a permanent misalignment.
Always register fixture cleanup before assertions. A bounded state waiter is a
diagnostic timeout, not a promise that every CI runner completes at a fixed speed.

App and API shard CLIs share `scripts/ci/test-shard-options.mjs`. Unknown/repeated
flags, non-integer values, invalid coordinates and empty selections fail even with `--check`;
regressions exercise both actual Yarn command entrypoints, not only the parser.
The shared coordinate-validation cases run once with assertions that both runners
use that owner. Exact-once discovery and the existing round-robin assignment remain covered.
In the four-runner API matrix, only `local-upgrade-runtime.test.ts` is included in
each runner: `RIVET_API_RUNTIME_SHARD=1/4` through `4/4` partitions its registered
scenarios exactly once. All other files keep their original single assignment.
Each hosted runtime partition runs two isolated scenarios at a time. Full local
runs retain all scenarios with four workers; arbitrary file partitions retain
their existing semantics. CI sets `RIVET_API_TEST_RUNTIME=prebuilt` for migration
subprocesses, using the restored API tsc output, including supervised restarts.
Missing compiled entries fail explicitly; local defaults still use `tsx` source.
Local full App runs and CI shards use that same explicit file list, including
TSX and `.spec`/`.mts`/`.cts` tests, in batches of at most 32 files. No implicit
Node discovery pass can omit a supported suffix or run an unrelated test twice;
the batch limit also applies to growing CI shards on Windows.
App shards opt into `RIVET_APP_TEST_DEPENDENCIES=prebuilt` in CI. The runner
validates compiled exports before testing and never rebuilds Core in that mode;
a missing or unloadable artifact stops the shard before any tests start. Local
runs default to `build` and still build Core automatically. Unknown mode values
fail closed. This avoids four redundant builds without trusting stale local output.

Hosted Vite spellcheck contracts load the real build configuration once and
execute its dictionary plugins. They import the emitted browser modules and check
real dictionary contents, deduplication, unrelated-module passthrough and optimizer
exclusions, instead of matching plugin implementation text. Provider subpaths
are checked against the effective aliases and existing resolved files.
The API WebSocket harness now rejects malformed frames through its waiter and
always removes its own listeners while preserving other subscribers. Its compact
regressions cover successful completion, parser failures, close/error, empty
expectations and both sides of the timeout using mock timers, not sleeps.
Socket teardown preserves waiters and other observers, consumes expected
handshake-termination errors, and removes its own temporary listeners on close.
Policy recheck tests advance exact interval/deadline boundaries and prove departed
subscribers stop while remaining ones continue. Evaluation metrics tests hold a
read open while advancing three real scheduler cycles, verifying claims keep
running without overlapping aggregates. Authorization-revocation reconnect tests
advance beyond the maximum backoff rather than sleeping for a presumed delay.
Keep source-reading exceptions as a shrinking migration queue. Fixture-only reads
in storage/crash-recovery tests are explicitly classified and still executed;
they are not implementation-source contracts or permission to suppress such tests.

After changes to this infrastructure, run `yarn test:style`, the App/API shard
runner tests, affected package suites, and `yarn studio-server:ui:ci` for browser
coverage. Run `test:style` before runtime suites because it rebuilds Core. Inspect
failure artifacts rather than adding retries or increasing sleeps to hide failures.

`check-ai-runtime-boundaries.mjs` prevents Generate using AI and the graph builder
from regaining legacy Chat/Azure endpoint seams. It also keeps the selectable
legacy Graph Builder on `runLegacyGraphBuilderDraft` plus the atomic editor
commit gateway and rejects direct `graphState` publication or history clearing
from its host hook. `check-desktop-shell-contract.mjs`
owns static Tauri minimum-size/macOS-menu invariants that previously lived in a
brittle TSX source parser. `check-editor-boundaries.mjs` prevents low-level Monaco
owners from importing app state/product layers.

The documentation-link checker validates local Markdown links in root-level
docs and recursively under `developer-docs/`, including Studio Server and audit
pages. It skips external URLs, strips anchor fragments, and ignores fenced code
blocks. Paths resolve relative to the containing document and must remain inside
the repository. Passing establishes target existence, not heading-anchor validity,
correct commands, current source semantics, or runtime behavior.

Use [Refactor Baseline And Verification](./REFACTOR-BASELINE.md) to assemble the
complete pre/post-refactor checks. `build:all` and `test:all` are aliases for the
shared Rivet package set, not exhaustive checks of every workspace and deployment.

`check-legacy-graph-creator-rollback.mjs` owns the temporary legacy Graph
Creator rollback boundary. The former 1 MB `graph-creator.rivet-data` bundle
was not imported by either Graph Builder implementation and has been retired:
the hardened legacy path uses the live safe authoring catalog, while the
transactional path's compact checked knowledge is covered by
`check-graph-builder-node-specs.mjs`. The check rejects restoring the retired
bundle, regression of removed legacy repository-discovery, nested-research,
dormant mutation, and per-operation publication nodes, and reintroducing a
runtime dataset dependency.

`check-graph-builder-policy.mjs` owns the small transactional policy project's
serialized topology and runtime manifest. It deserializes
[`graph-builder-policy.rivet-project`](../packages/app/graphs/graph-builder-policy.rivet-project),
checks its two stable graph/LLM/output seams against
[`graph-builder-policy.manifest.json`](../packages/app/graphs/graph-builder-policy.manifest.json),
instantiates every node through the four-node minimal registry, verifies every
connected port, and rejects extra graphs, nodes, capabilities, outputs, stale
schema edges, prompt drift, serialized secrets/headers, tools, retries, cache,
partial output, reasoning, usage, request-status/body exposure, or alternate
custom-provider programmatic/environment credential lookup names. It then
compares both files with the output of the Core node factories and serializer,
so a structurally safe but stale asset also fails. Run the focused unit and
asset checks with:

```powershell
node .yarn/releases/yarn-4.17.1.cjs tsx --test scripts/checks/check-graph-builder-policy.test.mjs
node .yarn/releases/yarn-4.17.1.cjs check:graph-builder-policy
```

`yarn check:graph-builder-assets` is the release-facing aggregate gate. It
runs the legacy Graph Creator rollback-boundary check plus the policy and
generated node help/specification checks. The node-spec command first builds Core's ESM
output because the app authoring catalog deliberately consumes Core through its
public package export; this keeps the aggregate gate valid in fresh CI
checkouts where `packages/core/dist` does not exist yet. The checker then uses
that same compiled export for its built-in registry, avoiding a mixed
source/compiled module graph. Keep release workflows on this aggregate command
so adding a transactional asset does not silently leave packaging prerequisites
behind.

Policy-runner unit and mocked-provider contract tests use
`policyRunnerTestFixture.ts` to construct the same sealed two-variant shape in
memory. They must not read the serialized repository asset directly: exact
asset text, prompt hash, serialization, and freshness remain the checker's
responsibility, while runtime tests own processor behavior and provider wire
contracts. The current runtime selects the text variant for every provider, so
the wire tests must reject a Graph Builder `json_schema` request for OpenAI,
Anthropic, Google, and Custom providers. The packaged schema variant stays
freshness-checked but inactive until a separate provider-safe decision DTO and
normalization adapter are implemented and tested.

After an intentional checked prompt, topology, manifest, or Core-default
change, regenerate both files together:

```powershell
node .yarn/releases/yarn-4.17.1.cjs check:graph-builder-policy --write
```

`check-graph-builder-evaluation.mjs` validates the frozen public fixture,
threshold, holdout-contract, and manifest assets. It also guards the concrete
execution seams: production and evaluation must both invoke
`runLegacyGraphBuilderDraft` for hardened legacy and
`createPlanBGraphBuilderSessionRuntime` for Plan B. The focused runtime-adapter
suite drives those real host runtimes with deterministic fake policy/agent
executors, so it needs no credentials and must report provider accounting as
unknown rather than inventing attempts:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app exec tsx --test src/features/graphBuilder/evaluation/runtimeAdapters.test.ts
node .yarn/releases/yarn-4.17.1.cjs check:graph-builder-evaluation
```

Credentialed development comparisons may supply the bundled legacy executor,
the checked Plan B policy runner, and their real attempt/audit collectors to
the same adapters. Collectors are created and consumed per fixture trial; reuse
is rejected so accounting cannot accumulate across observations. The retired
as-shipped legacy slot is artifact-only; the checker and adapters must never
synthesize it from hardened behavior.

`check-graph-builder-node-specs.mjs` constructs the built-in, project-aware
authoring catalog through the same app adapter used by transactional Graph
Builder sessions and compares its compact portable metadata with
[`graph-builder-node-specs.generated.json`](../packages/app/graphs/graph-builder-node-specs.generated.json).
Its package command builds `@valerypopoff/rivet2-core` ESM first; do not invoke
the `.mjs` file directly unless that output is already present and current.
The same checker derives bounded summaries from the checked node-reference
pages into
[`graph-builder-node-help.generated.json`](../packages/app/graphs/graph-builder-node-help.generated.json).
The live catalog consumes that help map so every built-in has useful search/read
context without loading source files or full documentation at runtime; the
node-spec file remains the deterministic freshness and packaging snapshot.
The asset contains choice IDs, display names, safe descriptions, independent
capability flags, explicit settings descriptors, safe defaults, and the
catalog fingerprint; it contains no source files, React editors, UI metadata,
plugin-opaque node data, or credentials. Update and verify it with:

```powershell
node .yarn/releases/yarn-4.17.1.cjs check:graph-builder-node-specs --write
node .yarn/releases/yarn-4.17.1.cjs check:graph-builder-node-specs
```

The second command is part of `yarn test:style`, so changing a built-in
authoring adapter, registered default, captured preference contract, or any
node-reference page that supplies generated help without refreshing the checked
assets fails locally and in CI. Run the write command before staging those
changes; do not wait for the CI freshness gate to discover the drift.

When changing the authoring semantics or transaction normalization contract,
also run the focused suites below. They cover project-aware and variadic ports,
secret-safe projection, boundary authorization, cycle-safe deterministic
placement, explicit LLM-tool/Delegate/Loop Until adapters, ambiguous
continuation and bounded-loop validation, run-mode envelope fields, and the
kernel rule that only newly created nodes may be repositioned:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app exec tsx --test src/features/graphBuilder/authoringSemantics.test.ts
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-app exec tsx --test src/domain/graphBuilder/graphBuilderTransactionKernel.test.ts
```

`yarn check:file-tree` rejects unignored generated paths and package source deep
imports. Existing deep-relative dependency debt is recorded per source/specifier
in `scripts/checks/import-boundary-debt.json`, not as a count ceiling. New edges,
obsolete allowances and duplicates fail; line movement is harmless. The parser
handles multiline, re-export, dynamic and type imports without reading comments
or authored code strings as imports. The CodeRunner runtime graph must not reach
Core's public barrels. The gate and its focused regressions run in `test:style`.

Core source entrypoints are declared once in `package.json.rivetSourceEntrypoints`
and consumed by Vite aliases and the CommonJS builder. Core's normal build also
checks built ESM/CommonJS export parity and executes authored code against both
public namespaces. Adding a public subpath requires matching source, ESM, types
and CommonJS declarations; published runtime resolution remains unchanged.

### Yarn PnP install state

The root `.pnp.cjs` and `.pnp.loader.mjs` files are tracked zero-install artifacts.
They are required before Yarn can start, so they must remain present in the working
tree, Git index, and `HEAD`. `node scripts/checks/check-pnp-install-state.mjs`
verifies all three locations without loading Yarn; `yarn check:pnp` is the
equivalent workspace command once Yarn can start. The
shared [setup-yarn action](../.github/actions/setup-yarn/action.yml) runs the same
check before dependency installation, which makes a commit that deletes either
loader fail with a direct diagnostic instead of a later Yarn "project has not been
installed" error.

The build workflow then runs `yarn check:pnp:fresh` immediately after its immutable
install. This second check requires the generated loaders to remain byte-for-byte
unchanged. It catches the opposite failure mode: package manifests or the lockfile
were updated without committing regenerated PnP dependency maps. The full build
follows this check and starts with the Core and Node workspaces, so undeclared
runtime imports fail under the same strict PnP resolution used by downstream
wrappers. Both `develop` and `main` run this workflow because wrappers consume
`main` directly.

If a local checkout is missing either loader, run the direct check first, then
restore the install state and stage the generated files:

```powershell
node scripts/checks/check-pnp-install-state.mjs
node .yarn/releases/yarn-4.17.1.cjs install --immutable
node scripts/checks/check-pnp-install-state.mjs --fresh
git add .pnp.cjs .pnp.loader.mjs
```

Do not remove these files during cleanup or include their deletion in a broad
`git add -A`. They are part of the repository's install contract, not disposable
build output.

The root `.yarnrc.yml` may also contain narrowly scoped `packageExtensions` for
upstream packages with undeclared runtime peers. `react-node-resolver` must
declare `react` and `react-dom` as peers because Atlaskit Select loads both at
runtime. Atlaskit's inline dialog, modal dialog, popper, and side-navigation
packages must expose `react-dom` to the peer-dependent packages they own; Vite's
bundler can conceal those missing declarations, but strict PnP component tests
cannot. Keep those extensions while Rivet uses these Atlaskit versions. After
changing an extension, rerun Yarn install and commit the resulting tracked PnP
loader update.

### `yarn lint`

Runs lint across:

- core
- node
- app
- evaluations
- app-executor
- cli

### `yarn prettier:fix`

Runs:

- `prettier --write .`

### `yarn publish`

Runs:

- `node scripts/publish-npm-packages.mjs`

This publishes only the public npm package set: `@valerypopoff/rivet2-core`,
`@valerypopoff/rivet2-node`, `@valerypopoff/rivet2-evaluations`, and
`@valerypopoff/rivet2-cli`. Build those workspaces before publishing.

## Per-Package Build Notes

### Core

`packages/core/package.json`:

- `build`: `build:esm` then `build:cjs`
- ESM output via `tsc -b`
- CJS bundle via `node bundle.esbuild.cjs`. The launcher itself is CommonJS so
  esbuild and its synchronous internal `require()` calls stay on Yarn PnP's CJS
  hook. Do not move this launcher back behind `tsx` or an `.mjs` entry: on Node 22
  Linux, imported CommonJS can otherwise reach the asynchronous PnP ESM loader
  through `require()` and fail because that loader has no `resolveSync()` hook.
- watch mode via `tsc -b -w`

#### CJS bundle alias strategy

The CJS bundle (built by `bundle.esbuild.cjs`) targets Node 16 and aliases several ESM-only dependencies to older CJS-compatible versions:

| ESM dependency | CJS alias       | Reason                   |
| -------------- | --------------- | ------------------------ |
| `lodash-es`    | `lodash`        | lodash-es is ESM-only    |
| `p-queue`      | `p-queue-6`     | p-queue v7+ is ESM-only  |
| `emittery`     | `emittery-0-13` | emittery v1+ is ESM-only |
| `p-retry`      | `p-retry-4`     | p-retry v6+ is ESM-only  |

The alias packages are installed via `npm:` aliases in `package.json`. Because the CJS `p-queue` alias wraps the default export differently, [`pQueueCompat.ts`](../packages/core/src/utils/pQueueCompat.ts) normalizes the import at runtime so consumers never need an inline type check.

ESM-only packages that cannot be aliased (e.g. `mdast-util-to-markdown`, `@google/genai`) use dynamic `import()` at call sites instead.

### Node

`packages/node/package.json`:

- `build`: `build:esm` then `build:cjs`
- CJS bundle reuses core's esbuild bundler script (same alias strategy applies)
- `pretest`: builds Core and Node in both ESM and CJS formats locally. CI uses `RIVET_NODE_TEST_DEPENDENCIES=prebuilt` to validate the same-commit compiled exports instead of building them again. Unknown modes fail closed.

Wrappers that embed this checkout but consume `@valerypopoff/rivet2-core` and
`@valerypopoff/rivet2-node` as built packages should not create symlinks inside the
Rivet workspace or change Rivet's package-manager mode. After building both
workspaces, run `yarn build:packages:local` or
`node scripts/create-built-package-artifacts.mjs --out-dir <dir>`. By default,
the script stages the `runtime` target (`core` + `node`). It also accepts
`--target hosted-web-deps`, `--target executor-runtime`, `--target wrapper`, or
`--include core,node,evaluations,app-executor` for custom sets. Custom sets
automatically include required local package artifacts such as core when node or
Evaluations is selected. The script validates built outputs, writes
package-manager-neutral `file:` package directories, rewrites generated
internal dependencies to local `file:` dependencies, copies the app-executor
bundle/sidecar artifacts when requested, and writes `rivet-build-artifacts.json`
with the resolved Rivet revision/ref. npm, Yarn, and pnpm based wrappers can
then depend on those generated local directories without pulling stale public
registry packages and without mutating this checkout's PnP/node-modules layout.
The artifact script recreates its output directory, so it refuses targets that
are the repo root, a parent of the repo root, inside this checkout outside
`.rivet-built-packages`, or overlapping a source package directory.

### App

`packages/app/package.json`:

- `start`: Vite dev server
- `dev`: `node scripts/dev.mjs`
- `build`: `tsc && vite build`
- `prepare:tauri`: rebuild `@valerypopoff/rivet-app-executor` before desktop launch/build steps

Current dev/build detail:

- `packages/app/scripts/dev.mjs` does a Windows-only cleanup pass for stale `src-tauri/target/*/app-executor.exe` processes before launching `tauri dev`, because Tauri's sidecar-copy step fails if a previous dev session left that copied sidecar binary locked
- The root Yarn setup uses Plug'n'Play. Keep the root `.pnp.cjs` and `.pnp.loader.mjs` files tracked even though they are generated, because `yarn dev` and other Yarn commands refuse to run scripts when `.pnp.cjs` is missing. `.yarn/install-state.gz` remains ignored/cacheable because Yarn can regenerate it from the tracked PnP loader and lock/cache state.
- `packages/app/scripts/dev.mjs` and `packages/app/scripts/prepare-tauri.mjs` use the shared `packages/app/scripts/pnp-env.mjs` child-process environment helper. It strips stale `NODE_OPTIONS` preloads for missing `.pnp.cjs` / `.pnp.loader.mjs` files, because some local checkouts can temporarily have Yarn PnP config plus a `node_modules` install layout; nested Tauri, Node, and Yarn sidecar commands must be allowed to start the pinned Yarn file instead of failing before Yarn runs.
- `packages/app/src-tauri/tauri.conf.json` runs `node ../../.yarn/releases/yarn-4.17.1.cjs prepare:tauri` before both dev and build commands, then uses that same pinned Yarn file for `start`/`build`. Keep those Tauri commands on the explicit root Yarn path instead of bare `yarn`: Tauri runs them from `packages/app`, and the explicit path avoids workspace package-manager drift and missing `.pnp.cjs` loader failures while still rebuilding the sidecar when app/core code has changed.
- `packages/app/src-tauri/vendor/` now carries the small vendored Tauri v1 plugin crates (`tauri-plugin-persisted-scope` and `tauri-plugin-window-state`) so Cargo no longer has to parse the upstream `plugins-workspace` template manifest during metadata/check/dev runs
- Vite bundle visualization is opt-in for normal app builds. Set `RIVET_BUNDLE_ANALYZE=true`
  before running `yarn workspace @valerypopoff/rivet-app run build` when a Rollup visualizer
  report is needed; CI leaves it off so routine builds do not spend time generating analysis
  artifacts.

#### pnpm sidecar binaries

The app also tracks `pnpm` sidecar binaries in [`packages/app/sidecars/pnpm`](../packages/app/sidecars/pnpm).

These binaries are currently intentional tracked artifacts because:

- Tauri lists `../sidecars/pnpm/pnpm` in `bundle.externalBin`
- package-plugin installation starts that pnpm binary through the Tauri sidecar shell API
- desktop builds should not depend on a user-installed global `pnpm`

Maintenance rules:

- Treat the directory as vendored binary artifacts.
- Keep [`packages/app/sidecars/pnpm/SHA256SUMS`](../packages/app/sidecars/pnpm/SHA256SUMS) updated whenever the binaries change.
- Keep [`packages/app/sidecars/pnpm/README.md`](../packages/app/sidecars/pnpm/README.md) updated with version/provenance notes.
- Keep `.gitattributes` marking the sidecars as binary and vendored.
- Treat macOS target suffixes as claims to verify, not as architecture evidence: use `lipo -archs` for every replacement. Rivet ships separate Apple Silicon and Intel packages, so it must never manufacture a universal pnpm sidecar by copying a thin executable.
- The finished-DMG verifier checks the matching bundled pnpm version and architecture before the release is uploaded.
- Executor packaging is likewise target allowlisted. A new desktop target needs an explicit `pkg` mapping and a native package-validation path; it must not fall through to an x64 binary based only on its target string.
- If the release pipeline later gains checksum-verified artifact downloads or Git LFS support, reassess whether these binaries should stay in normal Git history.

### App executor

`packages/app-executor/package.json`:

- `build`: `node scripts/build-executor.cjs`
- `dev`: `tsx watch --inspect=9228 --experimental-network-imports bin/executor.mts`
- `start`: build then run bundled executor

The CommonJS build launcher (`scripts/build-executor.cjs`) bundles the ESM source to CJS using esbuild, then compiles the CJS bundle into a native binary via `pkg`. Keeping the launcher itself in CJS avoids the Node 22/Yarn PnP mixed-loader failure described under Core; the ESM-only `execa` and `chalk` build helpers are loaded asynchronously after esbuild. CJS output format is required because `pkg` needs static analysis of `require()` calls. A custom esbuild plugin (`resolveRivet`) maps `@valerypopoff/rivet2-core` and `@valerypopoff/rivet2-node` to their workspace source entrypoints before package exports are resolved. This keeps the desktop Node executor in lockstep with local source edits and prevents stale `packages/core/dist` / `packages/node/dist` output from being bundled into a fresh sidecar.

Desktop executor binaries are target-specific. A non-empty `RIVET_DESKTOP_TARGET`
(otherwise Tauri's target-triple environment) selects `node18-macos-arm64` for
`aarch64-apple-darwin` and `node18-macos-x64` for `x86_64-apple-darwin`; a local
native build falls back to the Rust host target. The build refuses
`universal-apple-darwin`: an executor must be genuinely native for the package
it is embedded in, not copied under a universal filename. Tauri resolves the
target-suffixed `app-executor-<target-triple>` source from `bundle.externalBin`,
then installs it as the canonical `app-executor` runtime executable inside the
macOS app bundle. The finished-DMG verifier must check that runtime filename,
not the build-time target-suffixed source filename.

#### Apple Silicon packaging incident record and guardrails

Keep this section as institutional memory. In September 2026, Apple Silicon
support failed in several distinct layers. Fixing only the first visible error
would not have produced a trustworthy release:

| Stage                                           | Observed failure                                                                                                                                | Root cause                                                                                                                                                                                                                          | Durable fix                                                                                                                                                                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installed app starts Node executor              | `Bad CPU type in executable (os error 86)`                                                                                                      | An Apple Silicon app contained an Intel `app-executor` binary. The package label and app architecture did not make the sidecar native.                                                                                              | `build-executor.cjs` now maps `aarch64-apple-darwin` to `node18-macos-arm64` and `x86_64-apple-darwin` to `node18-macos-x64`, writes a target-suffixed build artifact, and rejects unsupported or falsely universal targets.                                    |
| Finished-DMG architecture verification          | `lipo` could not open `app-executor-aarch64-apple-darwin` or `app-executor-x86_64-apple-darwin` inside the app                                  | The verifier confused Tauri's target-suffixed **build input** with the canonical **installed runtime name**.                                                                                                                        | The verifier resolves `Contents/MacOS/app-executor` and `Contents/MacOS/pnpm`, while still validating each binary against the matrix target with `lipo`.                                                                                                        |
| Packaged executor smoke test                    | Expected `{ type: 'string', ... }`, received `{ type: 'any', ... }`                                                                             | The smoke assertion had drifted from the current Code node whole-output contract. The executor was correct; the test graph was not.                                                                                                 | The smoke graph declares an `any` Graph Output and asserts `{ type: 'any', value: 'native sidecar' }`, matching real execution semantics.                                                                                                                       |
| macOS bundle creation on GitHub's hosted runner | `hdiutil: create failed - Resource busy`, `hdiutil: couldn't eject "disk<N>" - Resource busy`, or `A timestamp was expected but was not found.` | The DMG helper can be busy during creation or unmount, or Apple's online secure-timestamp service can fail. The October 5 Intel failure occurred after successful app notarization and stapling, while detaching the scratch image. | `build-macos-dmg.mjs` retries these specific failures twice. It identifies mounted target-local scratch images through the system inventory, detaches them safely before deletion, and rebuilds through the full Tauri path. All other failures remain visible. |

The resulting Apple Silicon DMG was subsequently installed and its Node
executor was confirmed working on Apple Silicon hardware. That real-device
result is the acceptance baseline; an Intel build passing, a successful
TypeScript build, or a correctly named file is not equivalent evidence.

The following invariants are non-negotiable:

- Keep separate `aarch64-apple-darwin` and `x86_64-apple-darwin` matrix builds
  on matching native GitHub runners. Keep their Rust and `pkg` caches separated
  by target.
- Pass the same matrix target through the Tauri `--target` argument and
  `RIVET_DESKTOP_TARGET`. `prepare:tauri` rebuilds the executor inside Tauri's
  packaging path, so the sidecar build must receive the intended package
  target rather than guessing from a filename or stale artifact.
- Keep macOS executor target selection explicit and fail closed. Adding a new
  target requires a real `pkg` target, build-plan coverage, a matching pnpm
  binary, native-runner packaging, and finished-bundle verification.
- Preserve the two-name contract: Tauri discovers
  `app-executor-<target-triple>` and `pnpm-<target-triple>` as build inputs,
  then installs them as `app-executor` and `pnpm` under
  `Rivet 2.app/Contents/MacOS/`.
- Treat architecture as binary metadata. Verify the app executable,
  `app-executor`, and `pnpm` with `lipo -archs`; then verify signatures, start
  the packaged executor, execute a graph over its WebSocket, and invoke the
  packaged pnpm. File presence alone is insufficient.
- Keep the smoke graph synchronized with the actual Code-node DataValue
  contract. If that contract intentionally changes, update the graph and the
  assertion together and retain an end-to-end returned-value assertion.
- Keep the DMG retry narrow and bounded: only nonzero image-creation resource-busy,
  `hdiutil: couldn't eject "disk<N>" - Resource busy`, and missing secure-timestamp
  failures qualify. Cleanup stays confined to regular `rw.*.dmg` files in the
  current target's `release/bundle/macos` directory. Inspect `hdiutil info -plist`
  and match the complete image path before detaching its whole-disk device.
  Try normal detach first; force detach only that disposable scratch image after
  exit code 16. Other detach failures, malformed image inventory, or an unknown
  device stop cleanup and retry. Never delete a still-mounted image or detach by
  volume name, a device copied from build output, or a broad disk sweep.

Never “fix” this pipeline by doing any of the following:

- copying or renaming an Intel binary to an ARM filename, treating a filename
  suffix as proof of architecture, or requiring Rosetta for the Apple Silicon
  package;
- manufacturing a universal package from thin sidecars, weakening the
  unsupported-target error into an x64 fallback, or sharing target output/cache
  directories between architectures;
- removing `RIVET_DESKTOP_TARGET` from the release matrix or allowing
  `prepare:tauri` to reuse an executor built for another target;
- looking for target-suffixed sidecar names inside the installed `.app`, or
  changing `bundle.externalBin` without updating both the build-time and
  installed-name tests;
- weakening the finished-DMG gate to signature or file-presence checks, or
  replacing its real executor graph run with a mocked response;
- changing the smoke expectation merely to match observed output without first
  checking the node's declared Graph Output type and runtime DataValue
  semantics;
- retrying every Tauri, signing, notarization, compilation, or `hdiutil`
  failure, ignoring a final exit status, or deleting the whole bundle directory
  during retry. Broad retries hide deterministic defects and broad cleanup can
  destroy the correctly signed app being packaged.

When changing any part of this path, review these owners together:

- [`packages/app-executor/scripts/build-executor.cjs`](../packages/app-executor/scripts/build-executor.cjs)
  and its build-plan tests;
- [`packages/app/src-tauri/tauri.conf.json`](../packages/app/src-tauri/tauri.conf.json)
  for `bundle.externalBin` and sidecar permissions;
- [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml)
  for native matrix targets, target propagation, and per-target caches;
- [`.github/scripts/verify-macos-sidecars.mjs`](../.github/scripts/verify-macos-sidecars.mjs)
  and its canonical-name/smoke-contract tests;
- [`.github/scripts/verify-macos-dmg.sh`](../.github/scripts/verify-macos-dmg.sh)
  for final mounted-DMG verification;
- [`.github/scripts/build-macos-dmg.mjs`](../.github/scripts/build-macos-dmg.mjs)
  and its exact-error retry tests.

At minimum, run `yarn test:style`, the app-executor tests, documentation-link
validation, and both native macOS release matrix jobs. For a release-affecting
change, inspect the mounted app with `lipo -archs` and exercise Node executor
mode on real Apple Silicon hardware before declaring Apple Silicon support
healthy.

The app-executor binary accepts `--port` / `-p` and `--host` flags. The default
host is `127.0.0.1` for the desktop internal sidecar; hosted/container wrappers
can pass `--host 0.0.0.0` or set `RIVET_EXECUTOR_HOST=0.0.0.0` without patching
`executor.mts`. If no port flag is passed, `RIVET_EXECUTOR_PORT` can override
the default `21889`; custom ports must be valid TCP ports from `1` to `65535`.
Code-family `require()` resolution can likewise be redirected
with `RIVET_CODE_RUNNER_REQUIRE_ROOT` or `RIVET_CODE_RUNNER_REQUIRE_ANCHOR` so
wrapper runtimes can provide per-project libraries without string-rewriting
`NodeCodeRunner` or the app-executor worker runner. Hosted bootstrap code can
also expose `globalThis.__RIVET_PREPARE_RUNTIME_LIBRARIES__`; the app-executor
worker runner calls it before require-enabled/Rivet-capable Code-family nodes so Docker
or server wrappers can synchronize runtime libraries before module resolution.

## Hosted Wrapper Image Build Contract

Studio Server production Dockerfiles copy all workspace manifests, pinned Yarn,
lock/config/cache and the package-manager check before installation. Changing
application sources therefore preserves the dependency layer. Sources are copied
afterward without recopying the large Yarn cache. A repository guard requires
every workspace manifest in this dependency stage. API/executor runtime staging
includes compiled Core/Node/Evaluations exports, bootstrap modules and (for API)
compiled API/shared code, not unrelated desktop/docs/source/test trees. Retain
third-party node_modules for dynamic plugin/Code-node resolution, including each
included workspace's non-hoisted node_modules and relative links. Root modules
alone can resolve a different dependency version. Do not prune that dependency
surface merely to reduce image size. Included workspaces also retain their
existing package licenses and readmes. The staging regression verifies that local
overrides still win over an otherwise loadable hoisted version.

Shared compilation has a separate cache boundary: API/executor `runtime-build`
copies Core and Node before `build:runtime`; web `hosted-dependencies` copies Core
and Evaluations before `build:hosted-web-deps`. Both include their wrapper scripts
and root compiler inputs. The complete package/script sources still enter each
consumer before its own compilation. Keep those shared build stages derived from
the unpruned dependency installation; runtime-only pruning must not affect them.

`studio-server:verify:repo-structure` owns the production source-copy contract:
all manifests precede the immutable install, source directories follow it, and
`COPY . .` is forbidden because it would recopy the dependency cache. The API
`proxy-image-contract.test.ts` keeps executor ports, build targets, entrypoints
and Compose wiring under test; it must not require the retired whole-checkout
copy layout. `prepare-runtime-packages.test.mjs` exercises staged files and
dependency resolution behavior rather than matching Dockerfile text.
Build's existing static-validation job runs the image/launcher contract file
before docs/style checks, including PRs to `main`. These source-only tests need
no compiled workspace exports; keep this cheap check ahead of image publication.
API production compilation uses `tsconfig.runtime.json` to exclude test-only
deployment imports and the operator-only `maintenance/` directory. Runtime
packaging also excludes compiled maintenance tools from full development builds;
its fixture verifies that normal runtime maintenance remains included.
The ordinary API build still type-checks tests and operator tools. API and
executor Dockerfiles copy deployment tooling after application compilation,
preserving that cache across rollout-only repairs.
The API then bundles the autoscaler runtime closure and the fast candidate smoke
boots its actual packaged command as non-root/read-only without cloud access.
The separate minimal cleanup-worker image is scanned and published alongside the
qualification actor; changing its mounted driver bundle does not add application
or browser layers to the cleanup worker. See
[fast staging failure](studio-server/automated-runtime-qualification.md#fast-failure-before-and-during-staging).
The shared image-layout guard checks actual instruction order, not just the
presence of a manifest string: root inputs, Yarn cache, package-manager check
and every workspace manifest must precede installation; packages, scripts and
deployment sources must follow it. Synthetic fixtures in
`scripts/ci/ci-performance.test.mjs` reject absent/late inputs, comment-only
copies, early sources and whole-checkout copies, and accept CRLF/continuations.

Wrappers that build Docker images from this source should keep the Rivet build
surface narrow:

- API endpoint runtime images need built `@valerypopoff/rivet2-core` and
  `@valerypopoff/rivet2-node`; use `yarn build:runtime` and
  `node scripts/create-built-package-artifacts.mjs --target runtime`.
- Executor images need built core, node, and app-executor bundle/artifacts; use
  `yarn build:executor-runtime` and
  `node scripts/create-built-package-artifacts.mjs --target executor-runtime`.
  The app-executor binary artifacts are platform- and CPU-specific, so build
  this target on the same architecture that will run the executor image.
- Hosted web/editor images need built core and Evaluations plus app host/editor
  source under `packages/app/src`; use `yarn build:hosted-web-deps` and
  `node scripts/create-built-package-artifacts.mjs --target hosted-web-deps`.

Wrapper image builds do not need the CLI, docs, test suites, desktop Tauri
bundle, or full root `yarn build` unless the image explicitly packages those
surfaces. Cache image layers by the exact Rivet revision, not by a moving branch
name alone. The artifact helper records the resolved revision in
`rivet-build-artifacts.json`; wrappers can also pass `--revision <sha>` or
`RIVET_SOURCE_REVISION=<sha>` when the source checkout does not have `.git`.
Set `RIVET_SOURCE_REF=<branch-or-tag>` when the artifact manifest should record
the configured source ref separately from the resolved revision.

Studio Server images use the monorepo root as their Docker build context. Keep
the root `.dockerignore` aligned with that boundary: local Yarn PnP state,
Rust/Tauri targets, desktop sidecars, browser-test artifacts, and existing build
outputs are never image inputs. The checked-in Yarn cache, Yarn release, patches,
workspace manifests, and package source remain available to immutable installs.

For cache-safe PnP wrapper dependency install layers, copy only dependency
metadata before `yarn install`:

- root `package.json`
- `yarn.lock`
- `.yarnrc.yml`
- `.pnp.cjs`
- `.pnp.loader.mjs`
- `.yarn/releases/**`
- `.yarn/patches/**`
- `.yarn/plugins/**`, if present
- `package.json` files for declared workspaces under `packages/*`

Copy source files only after dependency installation. This keeps Docker
dependency layers stable when regular TypeScript/source files change.
Studio Server's own images use the node-modules linker instead: their
`.dockerignore` excludes host PnP loaders, and the dependency stage copies the
checked-in Yarn cache along with the manifests, lockfile and Yarn configuration.

### CLI

`packages/cli/package.json`:

- `build`: `tsc -b`
- `test`: `tsx --test test/**/*.test.ts`
- `start`: build then run CLI
- `docker-publish`: delegated shell script

The CLI now includes a small smoke suite so root `yarn test` / `npm run test` validates the package instead of failing on an empty test glob.

The CLI Dockerfile installs the published CLI package through its `RIVET_CLI_VERSION` build argument, and `docker-publish.sh` reads that value from `packages/cli/package.json`. Keep the package version and Docker publish flow aligned whenever the product version changes.

### Evaluations

`packages/evaluations/package.json`:

- dual ESM/CJS build similar to core/node

### Docs

`packages/docs/package.json`:

- Docusaurus local dev/build/serve
- `typecheck` via `tsc`

The public docs are part of the release surface. Keep them aligned with the
current Rivet 2 package/runtime model instead of preserving old fork-era
wording. In practice, docs changes should follow package renames, executor
contract changes, app-level plugin behavior, LLM Chat/HTTP Call output
contracts, Code-family runtime-permission changes, and wrapper/embedder seams.

## CI Workflows

Workflows live under [`.github/workflows/`](../.github/workflows/).

### Develop, staging and main

| Event                      | Workflows and scope                                                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push to `develop`          | Repository-wide **Build** plus changed-path **Verify Studio Server**                                                                                |
| PR into `staging`          | **Verify Studio Server** against the proposed merge; no general Build/desktop/Rust matrix                                                           |
| Relevant push to `staging` | **Build Images**, including full Studio Server verification, four candidate images, container smoke and the Kind upgrade and recovery gates |
| Push to `main`             | Repository-wide **Build**; relevant image changes also run **Build Images** and its applicable release gates                                        |

Build Images runs the source checks once. After they succeed, the four candidate
images, full Studio Server verification and the main-only qualification-image
publisher can run in parallel. Standalone verification and standalone tooling
publication each retain their own source checks. A failed, skipped or cancelled
source job blocks candidate builds. A failed candidate build blocks promotion.
All image builds, including
staging, tags, schedules and manual runs, require a proven Kind upgrade and both
recovery scenarios. The protected provider, capacity and hosted Evaluation
checks are separate manual options. See the
[source-check plan and validation record](./studio-server/image-build-source-checks-plan.md).

Promotion is gated by verification, candidate rehearsals and container vulnerability
scans of every published architecture at the exact candidate digest. Staging publishes
the staging branch and short-SHA aliases, never `latest` or the durable production
release pointer. Alias retags are not atomic and are not evidence that a run passed.
The managed staging and production rollout selects a successful main image build
in [**Release Rivet**](./studio-server/automated-runtime-qualification.md).
For a staging VM, wait for the intended **Build Images** run to succeed, then use
`yarn studio-server:staging` from the clean matching staging checkout. It checks
existing data mounts/volumes, commit labels and immutable digests before recreating
the current VM stack; it does not start a storage conversion. See
[the VM procedure](./studio-server/development.md#deploying-a-verified-staging-build-to-a-vm)
for environment/TLS handling and production-data risks.

### Independent rollout-tool repairs

Rollout-only scripts and the qualification actor and janitor recipes use the
tooling publisher. Changing just the janitor Dockerfile still selects Studio Server
verification on develop or a relevant PR. It does not start the four application builds.
Every local module bundled into the API autoscaler, including
`kubernetes-response-error.mjs`, selects **Build Images** on a staging or main push.
The packaging test checks the bundler's actual inputs against both the push rules
and the rule that permits reuse of an existing image.

Shared Docker build inputs also select verification and application builds. These
include `.dockerignore`, the base TypeScript configuration, the package-manager
check, the timing helper imported by the build wrapper, and the workspace
manifests used by the immutable install. Editing only CLI source or documentation
prose does not select a Studio Server image build.
General PR checks remain unchanged. Use the existing **Publish qualification images** workflow,
optionally passing `application_build_run_id` for an early compatibility check,
then select that tooling run and an existing verified application build in
**Release Rivet**. The release verifies unchanged application inputs and binds
the exact tooling identity through staging, publication and production. Runtime,
chart, dependency, application-image recipe or application-build-workflow changes
require a new application build. The same applies when the application scanner,
scan verifier, HA candidate admission or HA scenario runner changes. Select a
successful application build that ran those checks at their revised versions.
The initial pipeline migration therefore uses
normal application-build validation once. Local tests do not publish tooling or
authorize GCP work. See
[release inputs and evidence](./studio-server/automated-runtime-qualification.md#application-builds-and-independent-tooling).

### Candidate image download failures

[Build Images 41903036853](https://github.com/valerypopoff/rivet2.0/actions/runs/41903036853)
failed its candidate smoke before application checks on 2026-11-05: GHCR reset
the API layer download (`failed to copy ... connection reset by peer`). The image
had been built; this log did not establish an application failure.

The smoke runner now downloads its exact API, web and proxy references before
creating fixtures. A read-only pull gets at most three attempts, with 5/15-second
backoff, for recognised connection resets, TLS/socket timeouts or unexpected EOF.
Authentication, missing manifests/platforms, invalid references, digest/storage
errors and unknown failures stop immediately. Commands settle after their output
streams close, and pull progress remains visible. Compose uses
[`--pull never`](https://docs.docker.com/reference/cli/docker/compose/up/), so
startup cannot introduce an implicit unprotected download. The local-upgrade
rehearsal uses the same policy when a required image is missing locally.

Only image downloads are retried. Build, migration, application-test, fixture
mutation and publication failures keep their original failure semantics. The
source gate runs the transport-recovery and deterministic-failure regressions
before expensive builds. Provider qualification and production deployment are
separate operations; a locally passing retry regression does not qualify images.

The same run later exposed a diagnostic-capture race in the ordinary 502 fixture:
the main checkpoint could observe a failed request before the background sampler,
stop sampling, and omit the first-failure receipt. Both paths now share one
capture promise, also joined for a request that fails during observer shutdown.
Traffic failures still disqualify the rollout; no request is replayed. The real
HTTP regression forces the checkpoint-before-sampler ordering, requires exactly
one capture, and runs in the early source gate instead of waiting for deployment
contracts. Failed diagnostic capture remains best-effort and cannot hide the
original traffic failure.

### Runner capacity and process-shutdown fixture ownership

[Build Images 41910935217](https://github.com/valerypopoff/rivet2.0/actions/runs/41910935217)
exposed two further harness problems. Its shutdown regression tried to rebind a
terminated child's TCP port, which can be reused by another parallel fixture.
The test now records the exact child PID and requires it to be absent or terminal
before recovery. A live-process negative control and deliberate unrelated port
reuse guard that distinction; late writes and unverified receipts remain failures.
The Linux helper-exit fixture accepts both `ENOENT` and `ESRCH` when procfs
disappears during a read. Permission and other read failures still fail; a live
process still cannot satisfy shutdown. This regression runs in the early source gate.
The production process-group/taskkill shutdown contract is unchanged.

The lost-acknowledgement lane also exhausted the existing 20 GiB workspace floor
after running the managed gate. Disposable Kind runners with insufficient space remove only
their preinstalled Android, .NET and GHC SDK directories before dependency installs
and cluster creation. The preparation command refuses local, self-hosted and
non-Linux environments; it preserves Docker images/data, tool caches and checkout
files. It logs free space before/after and fails if the unchanged floor is not
met. SDK removal has a four-minute bound within the existing five-minute setup
step. A timed-out removal triggers a fresh capacity read rather than another
deletion attempt; it can continue only if the full 20 GiB floor is confirmed.
Other removal errors still fail. Runners already above the floor skip deletion.
The later HA check still enforces that floor and reports actual free GiB.
No GCP service, Helm resource request or production capacity setting changes.

Disk-preparation contracts and the real child-shutdown/port-reuse regression run
in the early source gate. Local validation stubs SDK deletion; actual reclamation
runs only on the disposable hosted CI runner. No global Docker prune, automatic
retry of failed tests or weakening of cleanup/accepted-work checks is introduced.

### Shared setup and cache behavior

Node/Yarn CI jobs should use
[`.github/actions/setup-yarn`](../.github/actions/setup-yarn/action.yml)
after checkout. The composite action installs Node `22.21.1` by default and
restores only Yarn's generated `.yarn/install-state.gz` file with a key based
on the OS, Node version, `yarn.lock`, and `.yarnrc.yml`.

The Build workflow installs through `node scripts/ci/install-dependencies.mjs`.
It runs the pinned Yarn binary with `--immutable --immutable-cache`, preserving
the inherited environment and automatic pull-request hardened mode. Yarn 4.17.1
can exit with its incomplete-execution sentinel (code 42 plus the exact
"unexpected empty event loop" diagnostic) during hardened resolution, before
tests start. Only that combination gets one retry after one second. Logs remain
live; repeated sentinel failures, validation failures, unknown exits, spawn
errors and cancellation still fail the job. No cache deletion, lockfile changes,
disabled hardened mode or unconditional retry is involved. Regression coverage
is enrolled in the existing `test:style` CI-performance suite. A successful retry
is install recovery, not evidence that subsequent tests passed.

The generated root PnP loader files (`.pnp.cjs` and `.pnp.loader.mjs`) are
tracked source inputs, not cache outputs. Do not exclude them from clean-tree
checks: if Yarn changes either file after dependency installation, commit the
updated loader with the lock/cache changes so fresh checkouts can run `yarn dev`
without regenerating install state first.

The main build workflow enforces this contract after the immutable install
(`yarn install --immutable --immutable-cache`) with `yarn check:pnp:fresh`, before
building Core and Node.
This prevents a stale committed loader from being masked by CI's install step and
then failing in a consumer that uses the tracked zero-install state.

The `.yarn/cache` package archives are also tracked repository inputs. Do not
restore that directory from `actions/cache`; doing so can reintroduce stale
archives from old cache keys and duplicates Git checkout work. `--immutable-cache`
validates the checked-in archive set quickly, and the npm publish workflow adds
the slower `--check-cache` checksum pass before publication.

The root `.yarnrc.yml` `supportedArchitectures` list must include every native
package axis expected by CI runners, not just the operating systems. Keep Linux
CI and desktop bundle jobs covered with `os: linux`, `darwin`, and `win32`,
`cpu: x64` and `arm64`, and `libc: glibc`; otherwise a Windows developer
install can leave native archives such as Rollup, SWC, esbuild, or Tauri CLI out
of the tracked cache, and the next `--immutable-cache` install will fail before
tests start.

The documentation stack uses `image-size` while reading checked-in image assets.
Root `resolutions` pins `image-size` 2.0.4, fixing the ICNS/JXL/HEIF parser loops,
and applies the checked-in PnP patch because its Node 22
file-handle path reads incorrectly from a Yarn zip archive. Keep the patch and
resolution together unless the package removes that PnP incompatibility; this no
longer requires `dependenciesMeta` or an unplugged package copy.

### Dependency security

Container dependencies have a separate fail-closed gate; Yarn/Cargo audits do not
cover NGINX or Alpine packages. Each runtime-image build scans its immutable
digest with pinned Trivy as soon as it is available, retaining sanitized reports
for the service/run/attempt. After manifest assembly, `scan-images` verifies those
reports against this attempt's exact source, digests and complete platform set.
Both stages fail closed and block image promotion on
High/Critical findings (including unfixed ones), incomplete reports or scanner
errors. There is no container exception or allow-failure path. See
[Container security](./studio-server/container-security.md) for local commands,
evidence, NGINX pins and the remaining lower-severity dependency findings.

`yarn security:audit` parses Yarn's recursive NDJSON audit output, discarding only
Yarn reporter lines in its `➤ YN####:` format, and fails closed on every other
non-JSON line. A nonzero audit command exit must first contain JSON finding output,
then is accepted only when at least one audit finding row was parsed, so a
reporter-only or transport failure cannot look like a clean audit. It fails on every
critical finding and every unreviewed high finding. Three bounded retries (after 10,
30, and 60 seconds) are reserved for known transient registry socket, DNS, rate-limit,
timeout, and server failures; malformed reports and all other command failures surface
immediately. Each audit child is also limited to three minutes, so a process that
stops responding is retried using the same bounded schedule rather than holding CI
indefinitely. The audit child alone defaults to npm's canonical
`https://registry.npmjs.org` registry and a two-minute HTTP timeout, while honoring
explicit `YARN_NPM_REGISTRY_SERVER` and `YARN_HTTP_TIMEOUT` overrides. Normal dependency
installation keeps its existing registry and timeout configuration. The audit passes
Yarn's `--no-deprecations` option because deprecation annotations require a metadata
request for every audited package but do not affect vulnerability findings. Temporary high-severity
exceptions live in
[`security/dependency-audit-exceptions.json`](../security/dependency-audit-exceptions.json)
and must name their package/advisory, normalized direct dependents, scope, reason,
owner, and expiry. The dependent allowlist prevents a docs/build exception from
silently waiving a new runtime ancestry for the same vulnerable package. The check
validates policy rather than a frozen advisory count, so a newly published high
finding or a new unreviewed dependent fails CI even when lower-severity counts
change.

The October 2026 CI repair replaces six obsolete exceptions with pinned upstream
fixes: Babel SystemJS 7.29.8, React Router's path-to-regexp 1.9.0, Picomatch 2.3.2,
serialize-javascript 7.1.2, pkg-fetch's tar-fs 2.1.5, and image-size 2.0.4. The
overrides preserve the consumers' APIs; serialization's newer major remains
CommonJS-compatible on the repository's supported Node 22+ runtime. Check the
documentation production build when refreshing its webpack/Babel dependencies.

No JavaScript audit exceptions remain after container remediation. A local Yarn
security patch remains necessary even though the newer upstream version lies
outside the advisory's current version range:

- Patched `http-cache-semantics` 4.3.0 synchronously revalidates zero-lifetime responses
  before honoring `max-stale` or stale-while-revalidate. This prevents security-
  zeroed cookies/private/no-store/no-cache/proxy-revalidate responses from being
  revived. Ordinary fresh and positive-lifetime stale public caching is retained;
  zero-TTL public entries conservatively revalidate too.

The `braces` 3.0.3 hardening patch remains: it limits nesting to 256 levels in
the parser and compile, expand and stringify AST walkers, without a caller
override. Ordinary watcher patterns and expansion retain their behavior. Its
exception was removed on 2026-10-24 because the current registry report no longer
contains that finding; an unused exception fails the gate. Removing the unused
waiver does not remove the independently regression-tested protection.

Yarn still reports the underlying versions for locally patched packages. No
current exception waives those versions: the audit gate still rejects new high
findings, expired or unused exceptions, and every critical finding. Remove a
local patch only when its replacement passes the same consumer-level regression tests.
Patch files retain LF endings. Their unified-diff format requires a single
context-marker space on empty context lines; the path-scoped Git whitespace
attribute recognizes that format without relaxing source-file whitespace checks.

`dependency-security-regressions.test.mjs` exercises these patches through
Docusaurus and both executor watcher paths, not a root library copy. Parser
attacks run in disposable children with a 15-second timeout so an infinite-loop
regression fails instead of hanging CI. It covers deeply nested patterns and
caller-supplied ASTs, serialized HTTP cache policies, security-zeroed entries,
normal expansion/caching, malformed image containers and ordinary PNG reads.

An exception for a parser used only by a build tool must state that the input is
repository-controlled and identify the owning toolchain. An exception for a
runtime dependency must instead identify the exact safe API boundary (for
example, a default-only ID generator) and must not treat unused vulnerable APIs
as a blanket runtime waiver. In both cases, retain the shortest practical expiry
and remove the entry as soon as a compatible upstream release exists.

When a transitive finding has a compatible upstream fix, prefer refreshing that
resolution with `node .yarn/releases/yarn-4.17.1.cjs up -R <package>` instead of
adding an exception. Commit the resulting `yarn.lock`, `.pnp.cjs`, and
replacement `.yarn/cache` archive together so zero-install CI resolves the same
patched dependency as local development.

The 2026-10-31 refresh advances the existing `follow-redirects` pin to 1.16.2
([cross-realm sensitive-header advisory](https://github.com/follow-redirects/follow-redirects/security/advisories/GHSA-mrwp-f3q8-3g9p))
and the scoped `joi@npm:^17.9.2` pin to 17.13.9
([multiple-email splitting advisory](https://github.com/hapijs/joi/security/advisories/GHSA-4528-x5fx-h6hg)).
These compatible patches preserve Axios and Docusaurus versions and add no audit
exception. The redirect regression resolves through Gentrace's Axios dependency
and exercises follow-redirects directly with real cross-realm option arrays,
object/array headers, ordinary same-origin requests and cross-host credential
stripping. This validates the underlying library without claiming Axios itself
reproduces the cross-realm issue. The Joi regression resolves through Docusaurus
Types and bounds malicious whitespace splitting in a disposable child, including
custom separators and validation after a length error with `abortEarly:false`,
while retaining valid multi-address input.

The 2026-10-24 refresh uses body-parser 1.20.9/2.4.0
([compressed-body advisory](https://github.com/advisories/GHSA-27r3-jxmh-p828)),
Undici 6.29.1/7.30.1
([response-decoding advisory](https://github.com/advisories/GHSA-xjj6-f33q-929c)),
DOMPurify 3.4.17 across app, web and Node asset consumers
([shadow-template](https://github.com/advisories/GHSA-cg2g-xh64-v4q7) and
[detached-hook](https://github.com/advisories/GHSA-mrv2-3pqr-j5jr) advisories),
and Zod 4.6.7 in the application and MCP SDK
([bounded-validation advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).
These fixes add no audit exceptions. Direct minimum ranges, transitive pins,
lockfile, PnP map and zero-install archives must stay aligned.

The version-specific `@google/genai@npm:0.12.0/zod` resolution also uses 4.6.7.
The pinned Google SDK 0.12.0 declares Zod 3 but its shipped JavaScript and declarations do
not import it. This narrowly scoped refresh avoids changing the Google SDK API;
it does not apply to future SDK versions or force all Zod 3 consumers onto Zod 4.
A child-process regression exercises an actual SDK tool-schema request and response through a
synthetic fetch transport, without credentials or external requests. Other
consumer-level regressions exercise both Express parser generations, both Undici
majors, and upper collection bounds before element validation. Sanitizer tests
cover split shadow-root expressions and hook-detached handlers in JSDOM and
headless Chromium, retaining ordinary Markdown and web-app rendering checks.

When a Studio Server workspace bundles a Rivet dependency that is also pinned by
Rivet Core, use Core's exact tested version rather than a wider caret range. A
separate range can silently select a different AI SDK adapter and introduce a
second runtime dependency chain; this happened with the OpenAI-compatible
adapter and its vulnerable Undici 5 dependency. Treat intentional adapter
upgrades as coordinated Core-and-host changes with their own compatibility
verification.

For vulnerable descriptors that multiple upstream tools still constrain, a root
`resolutions` override may be the safer refresh mechanism. Pin the reviewed
fixed release (rather than a floating caret), then run `yarn install` and the
audit. This keeps the zero-install lockfile deterministic while the owning
upstream packages catch up.

The root `shell-quote` resolution pins 1.11.0 across the `concurrently` development
launcher and other consumers. This fixes GHSA-pqg4-j6r4-53mv: a line terminator in
a string after a shell comment could end that comment and inject a command. No
audit exception is used. `dependency-security-regressions.test.mjs` resolves the
library through `concurrently`, verifies rejection of all four affected line
terminators (including parse/quote composition), and preserves ordinary quoting.
Keep its lockfile, PnP mapping and cache archive aligned with the root pin.

The root `js-yaml` resolutions keep `gray-matter`'s js-yaml 3.x path on 3.15.2
and ESLint's js-yaml 4.x path on 4.3.2, the patched releases for merge-source
CPU exhaustion. The root `svgo` resolutions keep both the SVGR and PostCSS
toolchains on 3.3.5, the patched 3.x release for `removeScripts` URL filtering.
Keep these pins until the owning documentation, lint, and SVG toolchains refresh
their declared ranges; this preserves zero-install determinism without a broad
major-version override. The root `postcss@npm:^8.4.21` resolution keeps the `rtlcss` documentation
toolchain on the same patched PostCSS 8.x release used by the rest of the
workspace. Keep that descriptor pinned until `rtlcss` or its owning Docusaurus
dependency refreshes the transitive lock entry; do not replace that fix with an
audit exception. The `nanoid@npm:^3.3.16` resolution keeps PostCSS's CommonJS
dependency on the supported NanoID 3.3.18 security patch, while the workspace's
direct NanoID dependencies use the same release. The `tar@npm:^7.5.4`
resolution keeps fsevents' optional `node-gyp` build helper on tar 7.5.22,
which fixes the audited `filesFilter` recursion denial of service without
changing node-gyp's supported major range. Likewise, keep the direct
`brace-expansion` resolutions for the `^1.1.7`, `^2.0.2`, `^5.0.5`, and
`^5.0.8` descriptors on their reviewed fixed releases. Keep the matching
`fast-uri` and `ip-address` resolutions current as well: they patch the Ajv and
Express rate-limiting dependency paths without waiting for every upstream range
to refresh. These paths are used by build-time glob consumers and server/runtime
dependencies; keep their deterministic lock entries current instead of
restoring the former audit exceptions.

The build workflow runs that JavaScript audit immediately after dependency
installation. A separate Rust job restores the pinned `cargo-audit` release from a versioned binary cache (installing it only on a cache miss) and
scans `packages/app/src-tauri/Cargo.lock`; keeping it separate avoids adding Rust
setup time to the normal Node build and avoids an indirect Node runtime from an
audit action. JavaScript exceptions that no longer match an audit finding are
blocking: remove them instead of carrying stale approvals forward. RustSec
advisories may be temporarily ignored only when the checked-in
[`audit.toml`](../packages/app/src-tauri/.cargo/audit.toml) and structured
[`rust-audit-exceptions.json`](../security/rust-audit-exceptions.json) agree.
The workflow validates that every Rust ignore is documented, has the upstream
constraint, scope, mitigation, owner, and re-review date, and is not expired.
It also audits the same lockfile without those ignores before the normal audit,
so a temporary Rust exception that no longer matches an advisory fails CI and
must be removed. Remove it as soon as a compatible fix is available.
The unfiltered report must explicitly declare empty advisory/target filters and
no severity threshold; its finding count and presence flag must match its list.
A filtered report can otherwise omit new vulnerabilities while still containing
every approved finding. CI accepts only the scanner's normal exit codes 0/1
before policy validation; unexpected exits and termination remain failures even
if JSON has already been written. The configured audit still runs afterward.

The November 9, 2026 SQLite repair upgrades the native evaluation-store dependency
to `rusqlite 0.41.1` / `libsqlite3-sys 0.39.1`, bundling SQLite 3.54.1. This fixes
[RUSTSEC-2026-0459](https://github.com/rustsec/advisory-db/blob/main/crates/libsqlite3-sys/RUSTSEC-2026-0459.md)
without an ignore. The SQLite dependency requires Rust 1.89; the desktop now
declares Rust 1.90 for Tauri 2. Desktop CI uses stable Rust. The existing evaluation-store
transaction/import tests also check the actual SQLite runtime is at least 3.54.0.
Keep that runtime check, the lockfile and the fresh unfiltered audit together.

The November 30 desktop migration replaces Tauri 1 with Tauri 2.12.7,
its maintained HTTP/updater plugins, and the existing native platform wrappers.
The locked graph now uses h2 0.4.21 and ZIP 9.9.0. A fresh unfiltered audit reports
zero vulnerabilities; all seven former h2/ZIP exceptions have been removed from
the JSON policy and Cargo ignores. The generic expiry, stale/new-finding and
unfiltered-report checks remain. The [dated review](./rust-audit-review-2026-11-30.md)
retains the historical exception decisions; the
[migration plan and qualification status](./desktop-http-updater-migration-plan.md)
record what has and has not been verified. Do not equate a clean audit with a
qualified installed update.

Tauri 2.13 currently conflicts with the dialog plugin's GTK dependency. The
native Tauri/build crates are pinned to the compatible 2.12/2.7 maintenance
versions, and the JavaScript API is kept at 2.12.5 across plugins. Rust 1.90 and
Cargo resolver 3 keep the selected native dependency graph compatible with its
declared minimum. Native TLS/system proxy behavior is retained; HTTP cookies
are not newly enabled. Informational RustSec reports remain visible and no
new vulnerability waiver was introduced.

Keep `plugins.http.scopeRedirects: true`: the HTTP plugin otherwise validates
only the starting URL and can follow a redirect outside the HTTPS scope. The
desktop shell contract guard enforces this setting. The native follow-up probe
verified that allowed redirects still work and forbidden destinations receive
no request; filesystem, updater and local-window permissions are unchanged.

The desktop npm-plugin loader retrieves replacement metadata and archive bytes
before deleting the installed copy. HTTP errors are reported before writing or
extracting the archive, so a metadata/server/transport failure preserves the
existing plugin files. Focused tests retain the successful replacement path as
well as those failure cases.

Weekly Dependabot groups Yarn
production/development updates, Cargo updates, and GitHub Action updates into
reviewable pull requests.

Current reviewed JavaScript exceptions are limited to docs/build/lint tooling,
native build tooling, and the archived `pkg` executor packager. They are not a
waiver for runtime dependencies. The checked-in pnpm 8.8 desktop sidecar binaries
are outside Yarn's audit graph; their version, provenance, and hashes remain owned
by `packages/app/sidecars/pnpm/README.md` and `SHA256SUMS` and must be reviewed as a
binary dependency during each sidecar refresh.

Use the pinned Yarn file for CI installs so workflow behavior follows the
repository toolchain instead of the runner's package-manager shim. Regular
release jobs should use `install --immutable --immutable-cache` so missing or
extra cache archives fail fast without rechecking every package over the
network. Keep `--check-cache` only on the npm publish workflow, where one
checksum-verification pass catches stale tracked archives before publication
without adding the same cost to regular build/test and desktop release jobs.

Desktop/Tauri jobs should also use `Swatinem/rust-cache@v2` after the Rust
toolchain is installed, scoped to `packages/app/src-tauri -> target`. Keep that
cache per runner OS/target; do not share a Tauri target directory across
platforms.

Desktop/Tauri jobs should also run
[`.github/actions/setup-pkg-cache`](../.github/actions/setup-pkg-cache/action.yml)
before `yarn tauri build`. The app executor sidecar build uses `pkg`, and `pkg`
downloads base Node.js binaries into `PKG_CACHE_PATH`. The composite action sets
that path under the runner temp directory with a Windows-specific PowerShell
step and a Unix `bash` step, then caches it by runner OS, architecture,
`yarn.lock`, `packages/app-executor/package.json`, and the app-executor build
script. Including the build script keeps the cache key fresh if the packaged
Node target changes. macOS jobs run natively on their matching architecture, so
their runner-specific cache keys must remain separate.

Build helper scripts that can hide meaningful work should report timings with
[`scripts/ci-timing.mjs`](../scripts/ci-timing.mjs). The helper prints
`Timing: ... took ...` to logs and appends the same values to
`GITHUB_STEP_SUMMARY` in CI. Current timing coverage includes the
`build-wrapper-target.mjs` workspace builds and the two `prepare-tauri` phases
(desktop version sync and app-executor sidecar build). Because the app package
typechecks its Node-side scripts, [`packages/app/tsconfig.json`](../packages/app/tsconfig.json)
must explicitly include the shared timing helper whenever `prepare-tauri.mjs`
imports it.

## `build.yml`

See [GitHub Actions performance](studio-server/ci-performance.md) for the measured
hosted baseline and the shallow-checkout, test-partition and desktop artifact
optimizations. These change execution placement, not the required coverage.

### Trigger conditions

- pushes to `develop` and `main`
- pull requests targeting `develop` and `main`

Superseded runs for the same ref are canceled. The final job remains named
`build`, so branch protection keeps the stable `Build / build` check while the
work behind it is parallelized.

### Parallel job graph

1. `compiled-artifacts` runs `yarn studio-server:build:dependencies`, then uploads the
   compiled Core, Node, Evaluations, and App Executor dependencies required by
   downstream package checks. GitHub Actions stores those selected paths relative
   to their shared `packages/` ancestor, so `package-tests` restores the artifact
   beneath `packages/`; this preserves each workspace package's declared
   `packages/<name>/dist` export path.
2. `package-tests` fans out the six longest lanes (two Core partitions and four
   deterministic App shards). `supporting-tests` runs Node, Evaluations, App
   Executor and CLI separately, with at most two jobs, so short lanes cannot
   occupy the six-job long-test matrix slots. The compiled-artifact job
   verifies every declared Core, Node, and Evaluations export is present and
   loadable, and that the executor bundle is present and syntactically valid,
   before upload; each package-test job repeats that check immediately after
   restore. This turns an incomplete artifact into a clear dependency error
   before package tests instead of unrelated `ENOENT` fanout. Each App shard
   selects `RIVET_APP_TEST_DEPENDENCIES=prebuilt`, validating and consuming that
   artifact instead of rebuilding Core. Local App runs retain automatic Core
   builds. Node uses the analogous `RIVET_NODE_TEST_DEPENDENCIES=prebuilt` mode.
   Core uses native Node test-runner partitions `1/2` and `2/2`, with four file
   workers per runner; local `yarn test:core` still runs the complete suite.
   Core's full, focused and shard scripts explicitly select its `tsconfig.json`
   and emit TAP. Full/shard patterns are quoted for Node to expand, keeping
   Windows invocations below the shell's command-line limit. For a focused check, use
   `yarn workspace @valerypopoff/rivet2-core run test:files test/path.test.ts`.
   A root `yarn exec tsx` command can omit the package compiler settings and is
   not equivalent Core evidence. Core builds also check representative direct
   module imports in fresh processes, before a public import can warm the
   registry. The import guard rejects inline-only type imports/re-exports in
   Core: use declaration-level `import type` / `export type` so types cannot
   create runtime initialization cycles.
   Every suite always runs, and changed-path selection is
   deliberately not used for the general correctness gate.
3. `frontend-build` restores verified dependencies and compiles the desktop App
   (TypeScript and production Vite) and CLI. This mandatory gate preserves the
   remaining root build coverage but no longer delays runtime tests by the
   roughly 80-second desktop bundle measured in the previous hosted run.
   `package-lint` fans out the same six source-only workspaces immediately; it does not
   wait for compiled artifacts. Test and lint matrices use `fail-fast: false`, so one
   failure cannot hide failures in other packages.
4. `static-validation` runs PnP freshness, source-only image/launcher contracts,
   docs typechecking, `yarn test:style`, and Prettier in parallel with compilation.
   Graph Builder assets are not checked in a second named step because
   `yarn test:style` already owns that complete gate.
5. `javascript-audit` runs separately, so an npm registry outage is clearly
   identified instead of appearing as an unrelated static-validation failure. Its
   20-minute job deadline contains the four-attempt audit policy and its setup time.
6. `rust-audit` runs independently. It restores the pinned `cargo-audit 0.22.2`
   binary from a runner/architecture/version cache and compiles it only on a
   cache miss; the advisory database itself is still refreshed by the audit.
7. The lightweight `build` aggregator fails unless compilation, every test and
   lint shard, desktop/CLI compilation, static validation, JavaScript audit, and Rust audit all succeeded.

Each substantive job records its wall time through
[`scripts/ci/job-timing.mjs`](../scripts/ci/job-timing.mjs). The helper writes a
compact duration to `GITHUB_STEP_SUMMARY`. The final `build` aggregator also
reads the Actions run start time and reports the complete Build critical path.
Use the per-job durations to distinguish runner work from orchestration or
runner queueing when evaluating the optimization target.
The final Build and Studio Server aggregators check out only that standalone
timing helper. Sparse checkout must not be used in test/build consumer jobs;
classification separately uses complete Git commit trees, not the working tree,
to find changed paths.

Desktop push releases share a cancellable per-branch lane, while each manual release has its own lane. A later push therefore cancels only an older push release, never a manual release. The final Pages transaction remains separately serialized across channels.

The artifact fan-out is an execution optimization, not a new build contract.
`yarn build`, `yarn test`, and `yarn lint` remain the canonical complete local
commands. Consumers restore compiled exports only after the same commit has
completed dependency compilation; the full build remains required by aggregation.

Artifact names deliberately stay stable within a workflow run: re-running only
a failed consumer job must be able to download the previous producer artifact.
Because `upload-artifact@v7` artifacts are immutable, each of these fan-outs
has exactly one producer and that producer sets `overwrite: true`; a re-run of
the producer then replaces its own stale artifact instead of failing. The same
rule applies to the shared frontend and three native desktop-release artifacts. Diagnostic Kubernetes
gate artifacts instead include `github.run_attempt`, preserving evidence from
each retry rather than replacing it.

The Studio Server verifier applies the same restore rule. Its build job uploads
compiled workspace outputs from `packages/`; the API shards, pure-web tests, and
deployment-contract jobs must download that artifact beneath `packages/`, never
the repository root. `upload-artifact` preserves paths relative to their common
ancestor, so restoring at the root would move `packages/core/dist` to
`core/dist` and make consumers fail module resolution even though the build job
succeeded. `check-ci-workflows.mjs` guards both fan-outs.

Studio Server deployment contracts fan out into three isolated lanes after that
build: managed storage/schema checks, deployment/Helm contracts and gateway/proxy
checks. The final `verify` job requires the complete matrix to succeed.
The real CLI journeys in `deployment-command.test.mjs` run in a Node test suite
with concurrency bounded to three. Each journey owns a unique checkout, stand-in
state/lock, simulated clock, receipts and child processes; its individual commands,
interruption/recovery steps and assertions remain ordered. Do not share that
mutable fixture between concurrent journeys or increase every deployment test's
concurrency globally. The 20-minute CI deadline, per-command timeout, backup,
lost-acknowledgement and no-write-replay assertions are unchanged.
Other checks keep their existing ordering, including the proxy's real DNS-cache
expiry and outage/recovery waits. No check is removed or converted to a warning.

Local Node 24.21.0 Linux verification (2026-10-28) passes all 24 real CLI cases
with no skips in 10m21s (`artifacts/deployment-command-concurrent-linux.log`).
The test container has networking disabled; no Kubernetes cluster or cloud
qualification is involved. The fixture-lock, operation-safety and CI support set
passes 46 tests (`artifacts/deployment-command-concurrency-support.log`).

The subsequent GitHub deployment lane passed in 11m33s. A separate repository
contract failure happened before any checks: its full-history checkout stalled
for the entire 15-minute job. That job now checks out only the current commit
(five-minute checkout limit), then runs `scripts/ci/prepare-migration-history.mjs`
before the unchanged migration-ledger verifier. Preparation fetches only the
reviewed migration commit at depth three, without tags, other branches or
historical blobs, and has a three-minute Git deadline/four-minute step limit.
The shared pins in `deploy/studio-server/migration/evidence.mjs` identify the
source, subtree import and consolidation commits. Preparation verifies parent
links, source-tree identity and recursive tree availability; missing evidence
fails the job, never skips the ledger or falls back to fetching all history.
The real shallow-clone regression checks that HEAD, the working tree and remote
refs stay unchanged. A server without partial-clone support may send blobs too;
the exact-commit/depth and time bounds still apply.
Inspection disables lazy fetching and all transport protocols, including on
older Git versions, so a cache probe cannot secretly fetch unbounded history.
Ancestry is read from raw commit headers: `git show --no-patch` can still
prefetch historical diff blobs in a partial clone. The ledger itself also runs
with transports disabled, so verification never downloads additional history.

The repository-contract checkout uses `filter: blob:none` plus non-cone sparse
patterns `/*` and five exact negative paths under `packages/app/sidecars/pnpm/`.
Only the five native pnpm binaries are excluded; no wildcard hides future files.
Their README/checksum metadata, all authored source, tests and the complete
immutable Yarn cache remain present. Git's tracked-file
inventory still includes the binaries. Desktop packaging and other lanes retain
their ordinary full checkouts. Do not broaden the exclusion to source or tests.

The shallow snapshot measured on 2026-10-28 contains about 706 MiB of file data:
265 MiB of desktop sidecars, 366 MiB of compressed offline dependencies and
74 MiB of other files. Depth one alone does not remove that current-version
payload. A three-minute deadline proved too tight for cold hosted checkouts;
the reduced payload now has a bounded five-minute allowance, within the unchanged
15-minute job deadline. This is not a claim about wire size or a measured hosted
speedup. The real filtered-clone regression proves the excluded blob is not
downloaded, while HEAD, tracked inventory, source and cache remain intact.

Local checkout verification runs all repository-contract commands in a fresh,
cloud-isolated Linux clone with the exact exclusions and no preinstalled workspace
dependencies: offline immutable install, pinned migration evidence, the 517-file
ledger, production-cutover regressions, test style and repository structure.
The first full run completed in 61.2 seconds; that is local evidence, not a hosted
performance prediction. Production-cutover reported 247 passing tests and one
pre-existing opt-in image-rehearsal skip (no `RIVET_REHEARSAL_API_IMAGE` supplied),
plus three passing source-executor tests. The dedicated CI-performance suite now
has 15 passing regressions, including a similarly named sidecar source file that
must not be excluded. Local evidence is retained in
`artifacts/ci-cold-repository-contracts.log` and `artifacts/ci-sparse-checkout-*.log`.

The checkout also sets `GIT_HTTP_LOW_SPEED_LIMIT=1024` and
`GIT_HTTP_LOW_SPEED_TIME=30` for that step only. This protects low-throughput HTTP
transfers, not every fetch phase or the total duration of a healthy transfer.
The later three-minute cancellation log contains no low-speed abort and cannot
by itself identify an idle network connection; the earlier diagnosis overstated
what that evidence established. The overall action/job deadlines remain mandatory.
The CI-performance regression uses a real loopback Git HTTP request whose body
never arrives, and proves that Git's low-speed timeout—not the test's outer
deadline—terminates the fetch. It uses a one-second threshold only in the fixture.

Repository timing reports only run after timing started and outside cancellation,
so checkout failures do not generate a misleading missing-script cleanup error.
Local verification on 2026-10-28 passes all 13 CI-performance regressions on
Windows and offline Linux Node 24.21.0. A separate fresh filtered, shallow checkout
passes the real 517-file ledger with the explicit bounded fetch, unchanged HEAD
and about 2.6 MB of Git objects (including the selected ledger destination files).

`scripts/checks/check-ci-workflows.mjs` owns the checkout-depth, fetch deadlines
and evidence-before-ledger ordering contract. The API proxy/image contract does
not duplicate that policy: its old `fetch-depth: 0` assertion contradicted the
bounded preparation and caused API shard 1 to fail after the repository job had
passed. Verify changes here with the complete `proxy-image-contract.test.ts`
suite as well as the CI-performance regressions and workflow-policy checker.

A macOS job with no assigned runner and no steps/logs is distinct from a build
failure. GitHub may annotate it with hosted-runner acquisition/internal-server
errors and Apple Silicon capacity notices. Retry only the affected job/dependents
after inspecting those annotations; do not alter compilation, signing or test
policy to conceal unavailable infrastructure. A deployment-contract job cancelled
at its deadline instead requires investigating test duration, not treating it as
the same runner-allocation problem.

### Recovering a desktop runner-allocation cancellation

On 2026-11-04, [Developer Desktop Release 41891512301](https://github.com/valerypopoff/rivet2.0/actions/runs/41891512301)
for `488019eb9` lost its Apple Silicon job before checkout. GitHub recorded
`runner_id: 0`, no steps, a 15-minute acquisition interval and the annotation
"The job was not acquired by Runner of type hosted even after multiple attempts",
alongside ARM capacity notices. Build and Studio Server verification passed;
Windows packaging passed and Intel packaging continued independently. This is
hosted-runner unavailability, not evidence of a compiler or signing defect.
`macos-15` remains a supported ARM runner label; see the
[GitHub-hosted runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

Intel subsequently passed, including its packaged-executor checks, signing and
notarization. One job-specific rerun reused the successful jobs; Apple Silicon
again waited 15 minutes without a runner or any steps, then ended with the same
acquisition failure and capacity notices. [Attempt 2](https://github.com/valerypopoff/rivet2.0/actions/runs/41891512301/attempts/2)
therefore remains unqualified for desktop publication. No further retry was
started and no compiler, signing or architecture check was weakened.

For this failure, preserve completed jobs and recover only the cancelled job:

1. Inspect its check annotations and confirm that no runner or build step started.
2. Wait for the containing workflow to finish. GitHub rejects a job rerun while
   another job in that workflow is running; an HTTP 403 saying the run is already
   running does not queue a retry. Let healthy sibling builds settle.
3. Rerun the cancelled job once through its job-specific Actions control/API;
   retain successful artifacts and jobs. Observe the new attempt before taking
   another action. A timeout or missing write acknowledgement requires readback,
   not an automatic replay.
4. Verify that the native build, architecture checks, signing/notarization and
   publication succeed. An infrastructure retry is not proof of a working build.

Keep the remote branch head unchanged during that recovery if the release should
publish. The existing freshness checks intentionally skip publication after a
new push; pushing a documentation-only recovery note early must not invalidate
the attempt being recovered. Commit locally if needed, then push after release
settlement. Do not weaken native checks, rebuild successful platforms or switch
OS/architecture labels solely to conceal an acquisition failure. Continued ARM
capacity failures remain an infrastructure blocker requiring a new decision.

## `release.yml`

### Trigger conditions

- pushes to `windows-builds`
- tags matching `app-v*`

### Matrix targets

- `windows-latest`
- `macos-15` for Apple Silicon (`aarch64-apple-darwin`)
- `macos-15-intel` for Intel (`x86_64-apple-darwin`)
- `ubuntu-22.04`
- `ubuntu-22.04-arm`

### Current steps

Per matrix entry, the workflow:

1. checks out the repo
2. runs the shared Node/Yarn setup and restores Yarn install state
3. configures and restores the `pkg` base-binary cache
4. sets up Rust toolchains
5. restores the Tauri/Rust cache
6. installs Linux system dependencies where needed
7. runs `node .yarn/releases/yarn-4.17.1.cjs install --immutable --immutable-cache`
8. runs `yarn build:hosted-web-deps`
9. invokes `tauri-apps/tauri-action`

A separate Linux prerequisite job installs the pinned Yarn dependencies and
runs `yarn check:graph-builder-assets` once per workflow before any platform
bundle job starts. The gate covers the retained legacy context plus the Plan B
policy project/manifest and generated node help/specification assets. It is
platform-independent, so release workflows should keep it as one shared
prerequisite instead of repeating it in every Windows/macOS/Linux build job.

`yarn build:hosted-web-deps` builds only the core and Evaluations package outputs
that the app package typecheck consumes. The Tauri `beforeBuildCommand` still
runs `prepare:tauri` and the app `build` from `packages/app` through the pinned
root Yarn file, so the final app frontend and app-executor sidecar are built
once by the Tauri packaging path instead of being built once by the root
`yarn build` and again by Tauri.

### Tauri release details

The workflow currently uses:

- `projectPath: packages/app`
- `tauriScript: yarn tauri`
- draft GitHub releases
- separate native Apple Silicon and Intel macOS targets
- a single updater-manifest publication after every target bundle is present

The release-asset and updater-archive selectors have pure Node tests in
`.github/scripts/`; `yarn test:style` runs them. Keep those tests behavior-based:
they must prove that each native archive is selected exactly once and that a
wrong-architecture or universal-looking filename is rejected.

The updater publisher reads a previous `latest.json` before replacing it. If
the replacement upload fails, it restores that previous asset and fails the
job; if the release has multiple assets named `latest.json`, it fails before
deleting either one. This is not fully atomic at GitHub's asset API boundary,
but it keeps a transient publish failure from permanently removing a working
updater feed.

### Release secrets/environment

Current workflow references:

- `GITHUB_TOKEN`
- `TAURI_SIGNING_PRIVATE_KEY` (bound to the existing `TAURI_PRIVATE_KEY` GitHub secret)
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (bound to the existing `TAURI_KEY_PASSWORD` secret)
- Apple signing/notarization-related secrets for macOS release builds

## Desktop Release and Pages workflows

Rivet uses thin branch-specific callers plus one reusable implementation:

- [`.github/workflows/developer-windows-release.yml`](../.github/workflows/developer-windows-release.yml) selects the developer channel on `develop`.
- [`.github/workflows/official-windows-release.yml`](../.github/workflows/official-windows-release.yml) selects the official channel on `main`.
- [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) owns the shared Windows, macOS, docs, release-asset, and Pages behavior.

Push triggers are conservatively path-gated to desktop/runtime packages, public
documentation, release tooling, Graph Builder inputs, and root dependency
manifests. Studio Server-only and developer-documentation-only commits no longer
consume signed desktop runners. Manual dispatch remains available and always
runs the selected branch's release.

The read-only publication planner runs first. Developer push callers opt into
docs-only reuse: both the full push range and the range from the commit in the
published `developer-release.json` must contain only `packages/docs/` changes.
This second comparison is essential when a docs push cancels an earlier code
push before its installers publish. Incomplete history, missing/unavailable or
invalid metadata, or any other changed input retains the full native build.
Manual dispatch and official releases always use the full build. This does not
change native publication frequency for application changes or bypass the
separate Build workflow's checks.

In a full build, Graph Builder validation, frontend acquisition and documentation
building start concurrently. Build's existing Node 22 `frontend-build` job is
the single desktop compiler: it seals every output file with a SHA-256 inventory
and the source commit and uploads `rivet-desktop-web-<full SHA>`. Desktop Release
uses read-only Actions access to locate the exact same-repository, same-branch
**push** Build run and download its exact artifact ID. It verifies the inventory
without installing dependencies or recompiling, then hands that verified output
to Windows and both native macOS consumers. No PR/fork artifact, branch-tip
substitute, other SHA or unverified fallback build is accepted. Studio Server's
Node 24 build remains separate. Their explicit Tauri configuration
override verifies the complete restored inventory before preparing the native
sidecars; it does not repeat the frontend build. Missing, changed, extra or
non-regular files fail closed. Local Tauri builds keep their ordinary frontend
build hook. The Windows job produces MSI and
NSIS installers; the macOS matrix produces, signs, notarizes, staples, and
verifies separate Apple Silicon and Intel DMGs. The verifier requires exactly
one DMG before mounting it and exactly one app bundle inside it, requires the app
executable and both bundled sidecars to be thin executables for the selected
architecture with `lipo`, checks their signatures with `codesign`, starts the
packaged Node executor, opens its local WebSocket, runs a minimal
Code-to-Graph-Output execution through its worker, and runs the packaged pnpm
`--version` command. The smoke graph uses an `any` Graph Output because the
current Code node's whole-value output is intentionally an `any` DataValue; the
assertion verifies both that type and the returned value.

For docs-only reuse, native and Graph Builder jobs must be **skipped**, not
failed; the publisher explicitly requires the planner and docs build to succeed.
It downloads no new installers and publishes no release assets. Pages preparation
requires the primary channel's existing metadata to still match the exact
planned installer commit, preserves its bytes/URLs and same-site binaries, and
preserves the other channel as before (a never-published other channel may be
absent). Same-site downloads must match their recorded byte count before being
written; a shortened HTTP 200 response fails preparation without publishing new
metadata. This is a truncation check, not a substitute for signatures or a
cryptographic digest. A changed primary baseline fails preparation. Original version, label,
commit and timestamps remain attached to the old installers, never the docs SHA.
Existing branch freshness checks and serialized Pages publication remain active;
the explicit skipped-job gate must not admit canceled workflows.

Immediately before release assets or Pages preparation can be written, the
publisher runs `scripts/ci/desktop-build-evidence.mjs validated`. Native releases
pin both Build run ID and attempt from frontend acquisition. Docs-only releases
resolve the exact current docs SHA's Build independently (not the old installer
SHA). Only a completed, successful Build passes; failed/canceled runs, changed
attempts, identity mismatch, unrecovered API errors and timeouts stop publication. Signing
and packaging can overlap the remaining Build checks; **publication cannot**.
This is a point-in-time gate, not a lock against somebody subsequently rerunning
Build. The final asset branch-head check must run **after** this potentially long
wait and immediately before asset publication. In particular, manual workflows
are not canceled by newer pushes and must not publish using a head check from
before the wait. Pages retains its own subsequent branch-head check. If its first
deployment attempt fails, the retry rechecks the branch after that attempt and
the cancellation-settlement delay. A stale or failed freshness check prevents
the second deployment; the old check is never reused to authorize another write.

Evidence waits are bounded to 20 minutes, with individual HTTP calls bounded to
10 seconds and no redirect-following or modifying API calls. A listed artifact
must also expose its ZIP download redirect before handoff to the download action.
That read-only check polls a 404 for at most one minute within the original
deadline, retaining the same artifact ID and rechecking the Build identity and
attempt. Transient 429/500/502/503/504 responses may retry at most three
consecutive failed evidence passes, revalidating the pinned run, attempt and
artifact on every pass. Backoff honors `Retry-After` only within the remaining
original window; no deadline is extended. Permission, malformed-response and
transport errors still fail immediately. The helper never follows the signed
storage URL or sends it credentials. Missing or expired
frontend artifacts require rerunning Build before the desktop workflow. Artifacts
are retained seven days. Do not bypass the gate or rebuild an unqualified
frontend inside Desktop Release. Existing workflow triggers, manual entry points,
native release frequency, signing, audits and required aggregate job IDs remain
unchanged. Six short lint jobs are grouped into two lanes; four supporting-suite
jobs are grouped into two. Every original command remains required exactly once.

`scripts/ci/desktop-release-plan.mjs` and the real Pages-preparation CLI have
regression tests using disposable Git histories and actual local HTTP responses.
They cover unpublished application changes, malformed/missing metadata,
unavailable assets and a changed baseline without contacting the live site.
The repo-owned synthetic Pages contract lives in `postman/mocks/rivet-pages/`.
For an optional local CLI simulation (Postman CLI 1.70+), run:

```sh
postman simulation run postman/simulations/rivet-docs-publication.sim.yaml --port 4919 --no-history --output ndjson
```

Use `http://127.0.0.1:4919/pages/ok/` as `PAGES_SITE_URL`; the synthetic preserved
commit is forty `a` characters. `/pages/changed/`, `/pages/missing/` and
`/pages/asset-failure/` exercise rejection. No real credentials or release assets
are used. The ordinary Node HTTP regression tests reuse this contract and do not
require Postman or upload request history.

The read-only GitHub gate has a separate synthetic contract and simulation:

```sh
postman simulation run postman/simulations/rivet-build-evidence.sim.yaml --port 4920 --no-history --output ndjson
```

Use `GITHUB_API_URL=http://127.0.0.1:4920/github/ok/`, repository `fixture/repo`,
SHA of forty `a` characters, ref `refs/heads/develop` and a synthetic token. Run
`node scripts/ci/desktop-build-evidence.mjs artifact` or `validated`. `/failed/`,
`/rerun/` and `/unavailable/` replace `/ok/` for rejection checks. `/retry-list/`,
`/retry-run/`, `/retry-artifacts/` and `/retry-download/` model two transient errors
before recovery; `/retry-download-rerun/` and `/retry-download-replaced/` retain
the identity rejection checks during that recovery. The fixture
models the documented GitHub REST GET shapes; an owner-workspace mock was not
used. Normal CI runs the same contract over disposable local HTTP without a
Postman installation or provider credentials. Local tests do not certify actual
cross-run artifact transport, native signing or hosted timing; verify those in
the first complete hosted push run.

Notarization also requires exactly one DMG before signing or submitting anything;
it must never pick an arbitrary first artifact that differs from verification's
selection. Verification validates its target and artifact before allocating its
temporary mountpoint, immediately registers cleanup, and preserves the original
failure status. A failed detach leaves the mountpoint intact and fails an otherwise
successful check; cleanup only removes an empty directory with `rmdir`, never
recursively deletes mounted contents. Shell-level regression tests execute the
real release scripts against isolated mock tools to cover command ordering,
artifact ambiguity, validation/Gatekeeper failures and failed-detach safety.
These six native POSIX-script contracts run on Linux/macOS; Windows runs the
portable retry tests and explicitly skips the shell contracts because Git Bash
fork behavior is not the release runtime. Verify the shell contracts from Windows
in an isolated Linux container (no network or writable checkout is needed):

```powershell
docker run --rm --network none --mount "type=bind,source=$((Get-Location).Path),target=/repo,readonly" --workdir /repo node:22-bookworm node --test .github/scripts/staple-macos-dmg.test.mjs .github/scripts/build-macos-dmg.test.mjs .github/scripts/verify-macos-sidecars.test.mjs
```

The macOS matrix invokes [`.github/scripts/build-macos-dmg.mjs`](../.github/scripts/build-macos-dmg.mjs)
because the Tauri v1 DMG helper can occasionally receive
`hdiutil: create failed - Resource busy` or fail to eject its temporary image
with `Resource busy` on a hosted macOS runner. Those errors and Apple's
`A timestamp was expected but was not found.` signing error receive at most two
retries with 5-second and 15-second delays. Before retrying, detach any mounted
target-local `rw.*.dmg` scratch images by their inventory-confirmed device, then
remove them. The complete Tauri build is retried; notarization and finished-DMG
verification remain required. Compilation, other signing failures, permissions,
and all unrecognized bundling failures remain single-attempt failures.
The behavioral retry/cleanup tests in `build-macos-dmg.test.mjs` exercise bounded
retries, unrelated-image isolation, normal/forced detach, and fail-closed cleanup.
They run on every host; actual `hdiutil`/`plutil` execution and finished-package
verification require the native macOS release jobs.
Developer release runs 38370519350 and
[39686261579](https://github.com/valerypopoff/rivet2.0/actions/runs/39686261579)
exposed a separate earlier boundary: Tauri's own app stapling lost its Apple
CloudKit connection (-1005) after notarization was accepted. Tauri wraps native
stapler exit 68 as build exit 1. The original full-build retry repeated signing
and accepted notarization three times but never extended ticket retrieval itself.
The child build now gets a scoped PATH adapter,
[`.github/scripts/macos-build-tools/xcrun`](../.github/scripts/macos-build-tools/xcrun),
which intercepts only `xcrun stapler staple` and delegates to
[`.github/scripts/tauri-app-stapler.mjs`](../.github/scripts/tauri-app-stapler.mjs).
That helper accepts Tauri v1's exact `stapler staple -v <app>` invocation and
uses the six-attempt ticket retry budget below against the same signed app.
Its native command is absolute `/usr/bin/xcrun`, preventing adapter recursion;
argv (including spaces), cwd and final failure status are preserved. Other
xcrun operations, including notarization submission, pass straight through to
the native tool. The adapter's Node/helper paths are absolute and scoped to the
Tauri child process; Apple credentials and the original PATH remain available.
Exhausted app-ticket retrieval no longer qualifies for a full-build retry.
All signing, stapling, packaged-executor and release validation still run.
Regression tests cover three connection losses followed by recovery, permanent
errors, exhaustion without resubmission and child environment isolation. A POSIX
Bash fixture checks real adapter dispatch, quoting, cwd, output and exit status;
the native macOS test also checks non-stapling xcrun pass-through. Both macOS
release jobs run these contracts before signing. The extensionless
adapter must retain executable Git mode and LF endings. Linux fixtures do not
prove Apple availability or native release acceptance; those require macOS CI.
The complete failure history and the invariants that protect this path are
recorded under [Apple Silicon packaging incident record and guardrails](#apple-silicon-packaging-incident-record-and-guardrails).

DMG ticket retrieval has a separate, narrower retry boundary in
[`.github/scripts/staple-macos-dmg.mjs`](../.github/scripts/staple-macos-dmg.mjs).
Developer release run 38320930955 accepted the Intel DMG, then failed stapling
with exit 68 and an Apple `NSURLErrorDomain` connection-loss error (-1005).
The notarization script still signs and submits the DMG exactly once; only the
subsequent ticket retrieval is retried against those same bytes. Release run
38545458841 exhausted the original three short attempts with the same -1005
connection loss after acceptance. At most six stapler attempts now run, separated
by 5, 15, 30, 60 and 120 seconds, with a two-minute timeout and bounded output per
command (at most 15 minutes 50 seconds including all command timeouts). This
extends only the ticket-retrieval recovery window, not signing or submission.
Retry requires both exit 68 and an explicit
Apple network timeout, connection failure/loss or offline error (-1001, -1004,
-1005, -1009). Exit 68 alone, missing/invalid tickets, certificate trust errors,
rejected submissions and all unknown failures remain failures. Exhaustion retains
the final failure status. Final verification's `stapler validate` can independently
contact Apple and lose its connection even after successful stapling, signatures,
sidecar checks and app Gatekeeper assessment. `verify-macos-dmg.sh` therefore uses
the same helper with `--validate`, with the same six-attempt bound and classifier.
Each retry remains validation-only: it does not staple, sign or submit again.
Permanent validation errors and retry exhaustion still fail the step before the
DMG Gatekeeper assessment and artifact publication. All native signature, sidecar,
Gatekeeper and ticket checks remain mandatory; retry never skips verification
or resubmits an uncertain notarization request. Behavioral regression tests are
enrolled in `test:style`; actual ticket retrieval and final DMG acceptance still
require the macOS release runners.

The reusable workflow retains the existing rolling GitHub Release feeds and
`official-release.json`/`developer-release.json` download-page contract, now
with a required macOS architecture field.

Superseded push build work is canceled per channel/ref; manual releases do not interrupt an active release. Only the final publication
job uses the shared `rivet-docs-pages` concurrency group. That job performs
release-asset publication, opposite-channel metadata preservation, Pages
assembly, artifact upload, and deployment as one serialized transaction. Immediately
before release-asset publication and again before the Pages transaction, it resolves
the current remote branch head and skips a stale artifact SHA. This keeps developer and official publications from overwriting
each other without forcing their expensive platform builds to queue behind one
another.

A Pages deployment still gets one bounded retry after a transient first failure.
The shared publication job preserves the other channel from the live Pages site
before writing its own metadata, and aborts rather than silently dropping valid
published metadata.

The platform jobs continue using the pinned Yarn install, `pkg` cache, Rust
cache, and `yarn sync:desktop-version`. `yarn build:hosted-web-deps` now runs
once in the shared frontend producer rather than in each native consumer. macOS
signing requires `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
`APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, and
`APPLE_API_PRIVATE_KEY`. Installer-only workflows do not require Tauri updater
signing keys.

### Pages requirements

The repository's GitHub Pages source must be configured for GitHub Actions deployments. There are two supported setup paths:

- Enable Pages once in repository settings: **Settings > Pages > Build and deployment > Source > GitHub Actions**.
- Or add a `PAGES_ENABLEMENT_TOKEN` Actions secret. When that secret exists, the workflow passes `enablement: true` to `actions/configure-pages` so the workflow can create/enable the Pages site before deploying.

`PAGES_ENABLEMENT_TOKEN` must be stronger than the default `GITHUB_TOKEN`; `actions/configure-pages` requires a separate token for enablement. Use a fine-grained token with Pages write access for this repository, a classic token with `repo` scope, or a GitHub App token with `administration:write` and `pages:write`. After Pages is enabled, the normal deployment still uses the workflow's `pages: write` and `id-token: write` permissions.

The developer deploy job uses the historically named `developer-windows-pages` environment instead of the default `github-pages` environment. Even though the workflow now publishes Windows and macOS desktop downloads, keeping the existing environment name avoids requiring a one-time GitHub environment migration. This keeps the develop-branch installer feed from being blocked by production-oriented `github-pages` environment protection rules, such as "only main can deploy." If the `developer-windows-pages` environment is later given branch restrictions, it must allow `develop`.

The Pages release workflows use Node 24-compatible action majors (`actions/checkout@v6`, `actions/upload-artifact@v7`, `actions/download-artifact@v7`, and `actions/upload-pages-artifact@v5`) and do not force Node 24 globally with `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24`. The build itself uses the pinned Node `22.21.1` toolchain; that is separate from the JavaScript runtime used by GitHub's actions.

### Secrets/environment

The Pages release workflows do not pass updater-signing secrets. They explicitly request only Windows installer bundles and the two native macOS DMGs, so Tauri does not create updater zip bundles and does not need `TAURI_PRIVATE_KEY` or `TAURI_KEY_PASSWORD`.

The Pages macOS jobs use the same target-specific Tauri paths as the tagged
release workflow, but they do not publish signed updater feeds. Mac
signing/notarization is separate from updater signing: missing Apple secrets
should fail the matching macOS build before upload, while missing Tauri updater
keys should not affect these installer-only workflows.

Required macOS signing/notarization secrets:

- `APPLE_CERTIFICATE`: base64-encoded `.p12` export for the Developer ID Application certificate and its private key
- `APPLE_CERTIFICATE_PASSWORD`: password for that `.p12` export
- `APPLE_SIGNING_IDENTITY`: Developer ID signing identity, usually the full `Developer ID Application: ... (TEAMID)` name or the identity suffix accepted by Tauri
- `APPLE_API_ISSUER`: App Store Connect API issuer ID
- `APPLE_API_KEY`: App Store Connect API key ID, not the private key contents
- `APPLE_API_PRIVATE_KEY`: raw contents of the downloaded `AuthKey_<key-id>.p8` file; multiline PEM content is preferred, and literal `\n` newlines are also accepted by the helper script

Do not add `APPLE_API_KEY_PATH` or `APPLE_SIGNING_KEYCHAIN` as GitHub secrets for these workflows. They are runner-local paths generated by `prepare-macos-signing-env.sh` after writing `APPLE_API_PRIVATE_KEY` to a temporary `.p8` file and importing `APPLE_CERTIFICATE` into a temporary keychain.

For local macOS builds, the repo-root `.env` can use the same Tauri variables and point `APPLE_API_KEY_PATH` at a local `.p8` file in an ignored local-only directory. Local `.env` files and local key files are never read by GitHub Actions; mirror the values into repository or environment secrets before expecting the pushed workflow to produce a trusted DMG.

If the prepare step says `APPLE_SIGNING_IDENTITY did not match an identity imported from APPLE_CERTIFICATE`, the GitHub secret values are inconsistent: the `.p12` export must contain the private key for the Developer ID Application identity named by `APPLE_SIGNING_IDENTITY`. Export the identity from Keychain Access under **My Certificates**, not just the downloaded `.cer` file.

Optional Pages-release secret:

- `PAGES_ENABLEMENT_TOKEN`: only needed if the workflow should enable GitHub Pages automatically instead of relying on the one-time repository setting described above.

Deployment environment:

- `github-pages`: used by the main-branch stable release deployment. It should allow `main`.
- `developer-windows-pages`: historically named environment used by the develop-branch desktop Pages deployment. Leave it unrestricted or allow the `develop` branch.

Production updater/tagged desktop release workflows still use the updater-enabled Tauri packaging contract and therefore continue to require updater signing secrets. Keep the Pages release workflows installer-only unless one is intentionally promoted into an updater feed.

## `publish-npm-packages.yml`

### Trigger conditions

- pushes to `main`
- manual `workflow_dispatch` runs, guarded so jobs only execute when the selected ref is `main`

### Current behavior

This workflow publishes the public runtime packages under the `@valerypopoff`
npm scope. It intentionally does not run on `develop`.

The workflow:

1. checks out the repo
2. verifies the checkout starts clean
3. runs the shared Node/Yarn setup for the build, matching the repo development toolchain and restoring Yarn install state
4. installs dependencies with the checked-in Yarn release and `--immutable --immutable-cache --check-cache`
5. verifies that the four public npm package manifests use one lockstep version
   before building
6. verifies the retained legacy and Plan B Graph Builder assets with
   `yarn check:graph-builder-assets`
7. runs `yarn build:npm-public`, which builds `@valerypopoff/rivet2-core`, `@valerypopoff/rivet2-node`, `@valerypopoff/rivet2-evaluations`, and `@valerypopoff/rivet2-cli`
8. verifies that dependency install and package build touched only generated artifacts
9. uses Node `22.21.1` and npm `11.5.1` for npm trusted-publishing compatibility
10. runs `node scripts/publish-npm-packages.mjs --skip-clean-check` through npm trusted publishing with the GitHub Actions OIDC identity

The publish step intentionally skips the script's clean-tree check because this
job installs dependencies and builds ignored publish artifacts immediately
before publishing. The workflow performs cleanliness checks before install and
after build instead, so source changes still fail while Yarn install artifacts,
generated `packages/core/dist`, `packages/node/dist`, `packages/evaluations/dist`,
`packages/cli/dist`, `packages/cli/bin`, and
`packages/cli/tsconfig.tsbuildinfo` files do not block publishing.

### Versioning policy

The package manifest version is the release source of truth. The four public
npm packages are versioned in lockstep and must stay on major version `2`.
When bumping one npm-published package for a `main` release, bump all four
manifests together:
`packages/core/package.json`, `packages/node/package.json`,
`packages/evaluations/package.json`, and `packages/cli/package.json`.

This lockstep rule is a repository publishing contract, not a general npm
requirement. The publisher emits the four packages as one compatible release
family and rewrites internal `workspace:` dependencies to `^<family version>`.
Desktop, app-executor, documentation, and private Studio Server versions are
separate release tracks and must not be forced to match the public npm family.

- patch releases: `2.0.1`, `2.0.2`, etc. for compatible fixes
- minor releases: `2.1.0`, `2.2.0`, etc. for compatible features
- prereleases: `2.1.0-beta.1`, etc. publish with the `next` dist-tag unless `NPM_DIST_TAG` overrides it

The publish script refuses to publish if the four package versions disagree, if
the version is not semver, or if the major version is not `2`. It also checks
that the CLI Dockerfile's local-build fallback matches the lockstep package
version. It checks npm before publishing each package and skips package versions
that are already present in the registry, so re-running the same main-branch
workflow does not turn an already-published package into a hard failure.

### Prepared release versions (2026-12-10)

The [package review](PACKAGES.md#version-update-2026-12-10--editor-interactions-and-decision-ai-fixes)
compares each track with its own last actual bump through `36322b338`.
App `2.42.0` adds Comment click-through and held-B Databus previews. Studio
Server `1.49.0` adds collapsible Workflow events panels and carries compatible
recording, PostgreSQL-session and editor handoff fixes. Core/Node/CLI/Evaluations
use patch version `2.36.3` for the Decision AI fixes under npm lockstep.
App Executor `2.25.2` follows the compatible bundled runtime changes; Docs stays
at `2.34.0` because its package has not changed.

Desktop Tauri/Cargo versions are synchronized to App, and the CLI Docker
fallback is aligned with the public npm family. Run `yarn verify:desktop-version`,
`yarn check:npm-publish-versions`, `yarn check:pnp:fresh`, and
`yarn studio-server:verify:repo-structure` for version consistency. Release
publication, live advisory audits and deployment qualification remain separate
from this metadata update. Schema and Helm chart versions are unchanged.

Local validation passed the immutable cached install, version guards, PnP
freshness, manifest formatting and documentation links. The headless hosted
dialogs smoke test passed, including General Settings. The dependency lockfile
and tracked PnP loaders are unchanged.

### Prepared release versions (2026-12-04)

The [package review](PACKAGES.md#version-update-2026-12-04--combine-events-and-debugger-fixes)
covers changes through `ff02261c1`, using each track's actual previous version
bump. Studio Server advances to `1.48.0` for Combine events. Desktop `2.41.1`
and public Core/Node/CLI/Evaluations `2.36.1` carry compatible debugger fixes.
App Executor `2.25.1` rebuilds its bundled runtime. Docs `2.34.0` covers the
added event/query features and expanded user guidance.

Synchronize Desktop with `yarn sync:desktop-version`, keep the CLI Docker
fallback at `2.36.1`, and retain all five Server packages at `1.48.0`.
Validate Desktop/public/Server version guards, an immutable Yarn install,
PnP freshness and local documentation links. Workspace dependency ranges,
managed schema 25 and Helm metadata stay unchanged. This preparation does
not publish packages or deploy an installation.

Local validation passed the three version guards, immutable Yarn installation,
PnP freshness, manifest formatting and documentation links. The dependency
lockfile and tracked PnP loaders are unchanged. The focused Settings/sidebar
Playwright case passed headlessly against the candidate source server, whose
General Settings component receives version `1.48.0`.

### Prepared release versions (2026-11-29)

The [package review](PACKAGES.md#version-update-2026-11-29--execution-isolation-and-publication-reliability)
covers changes through `f6322ce63`, using each track's actual last version bump.
Prepare Studio Server `1.46.0`, public Core/Node/CLI/Evaluations `2.35.0`,
Desktop `2.40.0`, App Executor `2.24.3` and Docs `2.33.2`. The App/Server features
and additive public APIs warrant minor releases; the unchanged executor's
compatible runtime rebuild and the user-guide label correction use patches.

Keep all five private Server packages aligned. Sync Tauri/Cargo from the App
manifest and the CLI Docker fallback from the public npm family. Validate the
Desktop/public-package guards, immutable Yarn install, PnP freshness, repository
structure, documentation links and relevant browser behavior. Before pushing,
refresh the npm advisory audit and the unfiltered Rust report, validate the
existing Rust exception policy, and run Cargo's configured audit without another
fetch. Do not relax an audit exception or safety gate to prepare versions.

The version update changes no dependency ranges, managed schema or Helm metadata.
Captured web-app releases and per-app history remain documented future work.
Source validation, hosted CI, publication and production rollout are separate
states; preparing or pushing these versions does not establish release readiness.

Local preparation passed immutable installation, Desktop/public-family version
guards, PnP freshness, repository structure and documentation checks. Studio
Server, Desktop frontend and CLI builds passed. A headless Settings check against
the rebuilt frontend passed; its browser trace shows version `1.46.0` in Settings.
The fresh npm audit passed under the existing policy; the unfiltered Rust report
passed exception validation, and Cargo's configured `--no-fetch` audit passed.
No dependency range or reviewed security exception was changed.

### Prepared release versions (2026-11-26)

The review since version commit `aa50e6a79`, through `0c5068b89`, advances Studio
Server to `1.45.0` for compatible recording-storage capabilities and subsequent
reliability fixes. All five private Server packages keep the required product
version. Evaluations identity/synchronization fixes advance the public npm family
to `2.34.1`; Core, Node and CLI are release companions with unchanged implementations.
Desktop advances to `2.39.3` for fullscreen-output hit testing, patched Rust URL
dependencies and the Evaluations fixes. Docs advances to `2.33.1` for the corrected
Run statistics label. App Executor remains `2.24.2` because its code and bundled
Core/Node implementations are unchanged.

The [package review](PACKAGES.md#version-update-2026-11-26--recording-storage-and-reliability)
records the package-local changes separately from required companion bumps.
Validate with `yarn verify:desktop-version`, `yarn check:npm-publish-versions`,
an immutable Yarn install, `yarn check:pnp:fresh` and
`yarn studio-server:verify:repo-structure`. The CLI Docker fallback follows
`2.34.1`; Tauri and Cargo follow `2.39.3`. This release preparation changes no
dependency ranges, managed schema or Helm metadata and does not establish
publication, deployment or hosted performance. The two local validation anomalies
remain [unresolved](studio-server/bundle-merge-controller-refactor-plan.md#investigation-of-intermittent-local-validation-failures---2026-11-26).

Local preparation passed the Desktop and public-package version guards, immutable
Yarn installation, fresh PnP and repository-structure checks, and documentation
link validation. All 35 focused Evaluations store/synchronization tests passed.
The rebuilt web application passed four headless Playwright checks: the General
settings version is `1.45.0`, and the existing fullscreen-output cases still pass.
Native installer creation, npm publication and hosted rollout are separate gates.

### Prepared release versions (2026-11-21)

Studio Server `1.44.0` adds bounded upload waiting and recording memory
accounting, with earlier execution admission and bounded settings-check sharing.
The public npm family advances to `2.34.0` for Core's optional host capture
policy and discard APIs, HTTP response-body cleanup and serialization changes.
Desktop `2.39.2` and App Executor `2.24.2` rebuild with that Core. Docs `2.33.0`
covers upload admission and HTTP cleanup. The
[package review](PACKAGES.md#version-update-2026-11-21--bounded-recording-memory-and-request-admission)
records the actual version baselines and release companions.

Run `yarn sync:desktop-version`, then verify `yarn verify:desktop-version`,
`yarn check:npm-publish-versions`, an immutable Yarn install,
`yarn check:pnp:fresh`, and `yarn studio-server:verify:repo-structure`.
The CLI Docker fallback follows the public npm family. No dependency ranges,
schema or Helm metadata change is required for this version update; the managed
schema remains 23.

This is release metadata, not publication, deployment or a performance pass.
The [recording latency assessment](studio-server/recording-latency-repair-plan.md)
keeps the remaining serving-loop delay and inconclusive latency gates explicit.

### Prepared release versions (2026-11-20)

Studio Server `1.43.0` shares managed recording project snapshots. It compacts
eligible legacy snapshots in the background and retains playback compatibility.
The [package review](PACKAGES.md#version-update-2026-11-20--shared-recording-snapshots)
records the version baselines and rebuilds for the public npm and Desktop tracks.

Check `yarn verify:desktop-version`, `yarn check:npm-publish-versions` and an
immutable Yarn install. The CLI Docker fallback follows the public npm family.
For rollout, follow the [schema 23 maintenance cutover](studio-server/deployment-operations.md#schema-23-shared-recording-snapshots).
The cutover verifies the checkpoint and restored copy before migrating. Once
the new managed services start, sharing and bounded compaction run automatically.

### Prepared release versions (2026-11-19)

App `2.39.0` adds hosted history navigation to the shared editor. Studio Server
`1.42.0` adds frozen endpoint releases with dependency-aware revision history
and live-only Restore. Docs `2.32.0` explains the new publishing workflow.
The [package review](PACKAGES.md#version-update-2026-11-19--frozen-endpoint-releases)
records the version baseline for each track.

Use `yarn sync:desktop-version` to align Tauri and Cargo metadata with App. Verify
the release with an immutable Yarn install, `yarn verify:desktop-version`,
`yarn check:npm-publish-versions`, `yarn check:pnp:fresh`, and
`yarn studio-server:verify:repo-structure`. Run `yarn security:audit` against
the live npm advisory feed just before pushing. The
[frozen-release guide](studio-server/workflow-publication.md#frozen-endpoint-releases)
covers schema 22 and the capture setting.

### Prepared release versions (2026-11-18)

Review since `3105c6eaf`, through `bef3bd9c6` and the pending settings/monitoring
changes, prepares App `2.38.1`, the five private Studio Server packages `1.41.0`
and Docs `2.31.0`. App fixes tab ownership of fullscreen recording output;
Server adds live concurrency settings, resource monitoring and UI refinements.
Docs covers these capabilities. Core/Node/CLI/Evaluations remain `2.32.0`, and
App Executor remains `2.24.0`, because those tracks have no changes requiring a
release. The [package matrix](PACKAGES.md#version-update-2026-11-18--live-deployment-controls-and-resource-monitoring)
records package-local changes and the private lockstep companions.

Run `yarn sync:desktop-version` to align Tauri/Cargo with App, a fresh immutable
Yarn install, `yarn verify:desktop-version`, `yarn check:npm-publish-versions`,
`yarn check:pnp:fresh`, `yarn studio-server:verify:repo-structure` and the
documentation-link check. Dependency ranges, public-family versions and the CLI
Docker fallback stay unchanged. Schema 21 belongs to the implemented resource
monitoring feature; this metadata update adds no migration or Helm version
change and does not publish or deploy anything.

### Prepared release versions (2026-11-16)

Review from the last version-changing commit `4a43b4745` through `80d0f48c2`
prepares App `2.38.0`, the public Core/Node/CLI/Evaluations family `2.32.0`,
App Executor `2.24.0`, all five Studio Server packages `1.40.0`, and Docs
`2.30.0`. The [package matrix](PACKAGES.md#version-update-2026-11-16--data-bus-ordering-and-recording-statistics)
distinguishes local changes from release companions. Saved channel ordering,
its additive Core metadata and the expanded Run statistics UI warrant minor
releases; fixes are included without breaking existing interfaces.

Synchronize Tauri/Cargo metadata with `yarn sync:desktop-version` and the CLI
Docker fallback with the public family. Use a fresh immutable Yarn install,
then `yarn verify:desktop-version`, `yarn check:npm-publish-versions`,
`yarn check:pnp:fresh`, `yarn studio-server:verify:repo-structure` and the
documentation-link check. This metadata update changes no dependency ranges,
database schema or Helm chart metadata and performs no deployment.

### Prepared release versions (2026-11-15)

Review since the actual version bump `d02b3c656`, through `e120aa379` and the
pending comparison/settings fixes, prepares App `2.37.0`, the public
Core/Node/CLI/Evaluations family `2.31.0`, App Executor `2.23.0`, all five
Studio Server packages `1.39.0`, and Docs `2.29.0`. The
[package matrix](PACKAGES.md#version-update-2026-11-15--recording-evidence-runtime-snapshots-and-bundle-tools)
separates package-local additions from public-family companions. New recording
capabilities, optional lifecycle hooks and model support warrant minor releases;
the included refactors and fixes do not require major versions.

Synchronize desktop Tauri/Cargo metadata and the CLI Docker fallback. Validate
with `yarn verify:desktop-version`, `yarn check:npm-publish-versions`,
`yarn check:pnp:fresh`, `yarn studio-server:verify:repo-structure` and
`node scripts/checks/check-doc-links.mjs`. Regenerate install state with the
checked-in Yarn release and immutable lockfile/cache; retain existing dependency
ranges. Helm metadata and database schema numbers remain independent. Preparing
versions neither publishes packages nor deploys a release.

### Prepared release versions (2026-11-13)

The last version-changing commit for all tracks is `dca880e38`. Review through
`b5688d08c` prepares App `2.36.1`, the public Core/Node/CLI/Evaluations family
`2.30.0`, App Executor `2.22.0`, all five Studio Server packages `1.38.1`, and
Docs `2.28.1`. The [package matrix](PACKAGES.md#version-update-2026-11-13--executor-recovery-and-failed-recordings)
distinguishes additive public executor APIs from corrections to existing
preview, recording and comparison behavior and unchanged release companions.

Run `yarn sync:desktop-version`, then `yarn verify:desktop-version`,
`yarn check:npm-publish-versions`, `yarn check:pnp:fresh`,
`yarn studio-server:verify:repo-structure` and
`node scripts/checks/check-doc-links.mjs`. The CLI Docker fallback follows the
public-family version. Workspace dependency ranges, schema versions and Helm
metadata stay independent. These metadata edits do not publish or deploy a release.

### Prepared bundle comparison release versions (2026-11-12)

The actual per-track baselines are `54c429551` (desktop/public runtime/App
Executor), `488019eb9` (Docs) and `5b3a3fae7` (Studio Server). Review through
`3551e25c7`, plus the current Download bundle UI fixes, prepares these releases:

| Release track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.35.0` → `2.36.0` | Public hosted-comparison ownership, editable Newer projects and read-only reference/removed-graph inspection with normal save/navigation/recovery. |
| Public Core/Node/Evaluations/CLI | `2.28.0` → `2.29.0` | Additive side-aware Core comparison API; unchanged Node/Evaluations/CLI implementations remain required publishing companions. |
| App Executor | `2.20.0` → `2.21.0` | Source-bundles the updated Core API without a separate sidecar protocol change. |
| Five private Studio Server packages | `1.37.1` → `1.38.0` | Saved bundle comparison catalogs/pairs, matching, projected navigation and session lifecycle, plus compatible export-status and copy fixes. |
| Documentation site | `2.27.0` → `2.28.0` | New user guidance for comparing bundles and editing the Newer side. |

The [package matrix](PACKAGES.md#version-update-2026-11-12--editable-bundle-comparison)
distinguishes package-local changes from release companions. Synchronize desktop
Tauri/Cargo versions and the CLI Docker fallback. This does not change dependency
ranges, Yarn resolutions, Helm metadata or the managed schema.

Validate with `yarn verify:desktop-version`, `yarn check:npm-publish-versions`,
`yarn check:pnp:fresh`, `yarn studio-server:verify:repo-structure` and
`node scripts/checks/check-doc-links.mjs`. Reuse passed application checks for
unchanged implementation. Publication and deployment remain separate actions.

### Prepared release versions (2026-11-12)

Reviewing changes since `54c429551`, through `e2c1fa42f` and the accompanying
recordings UI/CI fixes, prepares Studio Server `1.37.1`:

| Release track                                  | Version             | Reason                                                                                                                                                                     |
| ---------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Five private Studio Server packages            | `1.37.0` → `1.37.1` | Compatible recording-search performance, metadata/pool fixes and immediate modal filtering. API/Web changed; Bootstrap/Executor/Shared remain required product companions. |
| Desktop, public npm family, App Executor, Docs | Unchanged           | No package-local changes since their actual previous version bumps.                                                                                                        |

The [package matrix](PACKAGES.md#version-update-2026-11-12--recording-search-and-modal-responsiveness)
records each unchanged track explicitly. The Studio Server manifests remain
lockstep; desktop Tauri/Cargo and the public CLI Docker fallback remain aligned
with their unchanged owners. No dependency, schema, chart or storage change is
part of this version preparation.

Validate with `yarn verify:desktop-version`, `yarn check:npm-publish-versions`,
`yarn check:pnp:fresh`, `yarn studio-server:verify:repo-structure` and
`node scripts/checks/check-doc-links.mjs`. Reuse the passed application regressions
for unchanged code and check the rebuilt versioned frontend locally. Image
qualification and deployment remain separate release steps.

### Prepared release versions (2026-11-11)

The latest actual version change for App, the public runtime family, App Executor
and Studio Server is `8165d45f4`. Changes through `c1073e833`, plus the accompanying
runtime and CI fixes, prepare these release tracks:

| Release track                       | Version change      | Reason                                                                                                                                                    |
| ----------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop app                         | `2.34.0` → `2.35.0` | Separate AI spending totals, timed graph deletion override, automatic Subgraph port adoption, navigation and bundled SQLite fixes.                        |
| Public Core/Node/Evaluations/CLI    | `2.27.1` → `2.28.0` | Shared cost projection, caller-aware bundle diagnostics and current-port adoption; unchanged Node/Evaluations/CLI source follows the publishing contract. |
| App executor                        | `2.19.1` → `2.20.0` | Bundles the new Core behavior without a separate sidecar protocol change.                                                                                 |
| Five private Studio Server packages | `1.36.0` → `1.37.0` | Bundle merging with automatic suggestions, review and drag/drop; export/validation fixes and safe local launcher restarts.                                |
| Documentation site                  | Remains `2.27.0`    | No package-local changes since `488019eb9`.                                                                                                               |

The [package matrix](PACKAGES.md#version-update-2026-11-11--bundle-merging-and-automatic-subgraph-ports)
distinguishes changed workspaces from release companions. Synchronize the desktop
Tauri/Cargo metadata with `yarn sync:desktop-version`; keep the CLI Docker fallback
at the public-family version. Existing workspace ranges, Yarn resolutions, Helm
metadata and schema versions do not change for a package-version increment.

Validate with `yarn verify:desktop-version`, `yarn check:npm-publish-versions`,
`yarn check:pnp:fresh`, `yarn studio-server:verify:repo-structure` and
`node scripts/checks/check-doc-links.mjs`. The package edits prepare a release;
they do not publish packages or start a deployment.

### Prepared release versions (2026-11-09)

Reviewing `488019eb9..70d83c638` prepares these independent release tracks:

| Release track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.33.0` → `2.34.0` | Cross-project history, Subgraph menus/ports, node-ID search, pinned workspace tabs and reference-check diagnostics. |
| Public Core/Node/Evaluations/CLI | `2.27.0` → `2.27.1` | Core port ordering uses stable caller port IDs; the other packages remain required lockstep companions. |
| App executor | `2.19.0` → `2.19.1` | Bundles the Core fix without a separate sidecar protocol change. |
| Five private Studio Server packages | `1.35.0` → `1.36.0` | Indexed graph-reference checks and backfill, additive shared bridge fields, HTTP retirement/Service handoff fixes, and rollout/staging/capacity hardening. |
| Documentation site | Remains `2.27.0` | No package-local changes since the preceding bump. |

The [package matrix](PACKAGES.md#version-update-2026-11-09--graph-reference-indexing-and-project-navigation)
records changed workspaces and release companions. Desktop Tauri/Cargo metadata
and the CLI Docker default follow their owning package versions. Workspace
ranges, dependency resolutions and Helm metadata remain independent. The existing
schema-19 expansion still requires the separately operated reference backfill;
these version edits do not add post-rollout indexing automation.

Validate with `node scripts/sync-desktop-version.mjs --check`,
`node scripts/publish-npm-packages.mjs --check-versions`,
`yarn studio-server:verify:repo-structure`,
`node scripts/checks/check-pnp-install-state.mjs` and
`node scripts/checks/check-doc-links.mjs`. No registry publication, image build,
cloud test or production activation is performed by this metadata preparation.

### Prepared release versions (2026-11-04)

Changes since the last coordinated bump, `2ec2b7085`, through `be4119e95`
prepare these compatible minor releases:

| Release track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.32.0` → `2.33.0` | New Decision AI model/cache authoring, simplified model selection, debugger history/reconnect improvements and highlighted connection styling. |
| Public Core/Node/Evaluations/CLI | `2.26.0` → `2.27.0` | Core adds Joey-1, cache-token accounting and optional debugger protocol fields; other workspaces are required family companions. |
| App executor | `2.18.0` → `2.19.0` | Source-bundled Core capability companion; no separate sidecar protocol change. |
| Documentation site | `2.26.0` → `2.27.0` | Model/cache guidance and session-local debugger history behavior. |
| Five private Studio Server packages | `1.34.0` → `1.35.0` | Project recording inspection, debugger isolation and rollout continuity, recovery and performance tooling. |

The [package matrix](PACKAGES.md#version-update-2026-11-04--decision-ai-recording-inspection-and-faster-updates)
distinguishes changed workspaces from release companions. Tauri/Cargo metadata
and the CLI Docker fallback are synchronized. Existing workspace ranges, Yarn
resolutions, Helm metadata and managed schema numbers remain unchanged.

Validate this metadata with `node scripts/sync-desktop-version.mjs --check`,
`node scripts/publish-npm-packages.mjs --check-versions`,
`yarn studio-server:verify:repo-structure` and
`node scripts/checks/check-doc-links.mjs`. Publication, new provider qualification
and production activation remain separate operations.

### Prepared release versions (2026-10-29)

All tracks last bumped in `ee0748968`. Reviewing that commit through `2edd4a77c`
prepares these compatible feature-release tracks:

| Track                               | Version change      | Reason                                                                                                                                                                                                                       |
| ----------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop app                         | `2.31.0` → `2.32.0` | Channel/run selection and exact managed controls; canonical bundle observation, latest-run history, graph-tree search and AI Cost presentation.                                                                              |
| Public Core/Node/Evaluations/CLI    | `2.25.0` → `2.26.0` | AI Cost subtree inspection and accounting, typed managed debugger protocol and optional Node hosting hooks; Evaluations/CLI are lockstep companions.                                                                         |
| App executor                        | `2.17.0` → `2.18.0` | Source-bundled Core/Node capability companion; no separate sidecar protocol change.                                                                                                                                          |
| Documentation site                  | `2.25.0` → `2.26.0` | AI Cost, recording refresh, channel pairing, shared controls, run selection and incomplete-history guidance.                                                                                                                 |
| Five private Studio Server packages | `1.33.0` → `1.34.0` | Managed channel/HA replay and control isolation, diagnostics, recording/statistics improvements and rolling-release/temporary-qualification tooling. Bootstrap/Executor have no package-local changes and remain companions. |

The [package matrix](PACKAGES.md#version-update-2026-10-29--isolated-debugging-and-scoped-cost-inspection)
distinguishes implementation changes from coordinated companion bumps. Managed
latest controls require scoped protocol support; older default-channel clients
remain observation-only. This does not change ordinary Node/generic debugger APIs.

Keep existing workspace ranges and Yarn resolutions. Synchronize App's
Tauri/Cargo metadata and the CLI Docker fallback; do not bump Helm or database
schema metadata as a side effect. Use the existing checks:

```sh
node scripts/sync-desktop-version.mjs --check
node scripts/publish-npm-packages.mjs --check-versions
yarn studio-server:verify:repo-structure
node scripts/checks/check-doc-links.mjs
```

No package publication, production change or cloud qualification is authorized
by preparing these versions.

### Prepared release versions (2026-10-27)

Every track last changed versions in `85615dc79`. Subsequent commits through
`3f606677f` plus the pending AI accounting/pricing and Run statistics work prepare:

| Track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.30.0` → `2.31.0` | Inline/profile pricing authoring, model selection, canvas-wire reliability, hosted Save As identity safety and collapsible-section accessibility. |
| Public Core/Node/Evaluations/CLI | `2.24.0` → `2.25.0` | Additive root-run AI accounting and price overrides, Baseten Elephant/Mammoth and Liquid d1.1, dataset ownership hardening; Node/Evaluations/CLI are required lockstep companions. |
| App executor | `2.16.0` → `2.17.0` | Bundles the new Core runtime; no sidecar protocol or package-local source change. |
| Documentation site | `2.24.0` → `2.25.0` | Cost statistics/coverage, token-pricing configuration and Decision AI model guidance. |
| Five private Studio Server packages | `1.32.0` → `1.33.0` | Cost statistics and recording metadata, guarded namespace/persistence operations, hosted access/Save As fixes, deployment recovery and security/CI hardening. Bootstrap and Executor remain family companions, not separate feature implementations. |

Minor increments reflect compatible capabilities. Tauri/Cargo metadata follows
App; the CLI Docker fallback follows the public npm family. Leave existing
workspace ranges and Yarn resolutions alone. Do not bump Helm or schema numbers
for this metadata change. The release already includes managed schema 18 and its
rollback-compatible floor 17; migration 17 adoption may require maintenance from
older installations. Ordinary backup, migration and exact-image release gates
remain mandatory. See [deployment operation contracts](studio-server/deployment-operations.md).
These versions are local release preparation, not publication or deployment.

Validate with `node scripts/sync-desktop-version.mjs --check`,
`node scripts/publish-npm-packages.mjs --check-versions`,
`yarn studio-server:verify:repo-structure` and
`node scripts/checks/check-doc-links.mjs`.

### Prepared release versions (2026-10-25)

All tracks last changed versions in `1ebeef366`. Changes since that baseline
through `390d5657a`, together with the Bounding Box feature, prepare:

| Track                               | Version change      | Reason                                                                                                                                                                                                |
| ----------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop app                         | `2.29.0` → `2.30.0` | Bundled question-image/Bounding Box capabilities, host and execution-coordination consolidation, observation lifecycle fixes, lazy viewers and Run Activity improvements.                             |
| Public Core/Node/Evaluations/CLI    | `2.23.0` → `2.24.0` | Additive question-local image Instructions and model-gated Jev Bounding Box definitions/responses, child ownership and registration hardening; Node/Evaluations/CLI are required lockstep companions. |
| App executor                        | `2.15.0` → `2.16.0` | Source-bundled Core/runtime capability companion; no separate sidecar protocol change.                                                                                                                |
| Documentation site                  | `2.23.0` → `2.24.0` | Question-image and Bounding Box authoring, provider limits and answer guidance.                                                                                                                       |
| Five private Studio Server packages | `1.31.0` → `1.32.0` | Hosted Decision AI additions, shared editor host policies, repository/resource ownership hardening and image security changes; unchanged private workspaces remain lockstep companions.               |

These are compatible minor releases, not a claim that every companion has
package-local source changes. Desktop Tauri/Cargo metadata follows App; the CLI
Docker fallback follows the public family. Workspace dependency ranges, Helm
metadata and database schemas stay unchanged. Preparing versions and pushing to
develop do not publish production releases, deploy GCP or qualify live model access.

### Prepared release versions (2026-10-24)

Before this update, all tracks except Docs last changed versions in `18437156c`;
Docs used `216625246`. Subsequent changes through `181b51496` plus this change set's Decision AI
timeout, pricing/image work, SubQ Snap integration and diagnostic hardening prepare:

| Track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.28.2` → `2.29.0` | Bundle-wide local execution visibility and recording UI/status/tab capabilities, plus presentation and safety fixes. |
| Public Core/Node/Evaluations/CLI | `2.22.1` → `2.23.0` | Jev image assets and 1.14 pricing, SubQ Snap Decisions integration, removed node-wide classifier timeout, long-retry hardening and consistent Decision AI diagnostics; Node security update and required family companions. |
| App executor | `2.14.2` → `2.15.0` | Bundled Core/runtime companion for Jev/SubQ and timeout changes, not a new sidecar API. |
| Documentation site | `2.22.0` → `2.23.0` | New bundle-execution, recording and Decision AI/Jev/SubQ guidance. |
| Five private Studio Server packages | `1.30.0` → `1.31.0` | Opt-in backend overlap/housekeeping handover and readiness capabilities, recording/bundle routing refinements and hosted editor updates. |

The [package inventory](PACKAGES.md#version-update-2026-10-24--backend-overlap-recording-ux-and-jev-images)
distinguishes implementation work from required release companions. The old
run-node timeout fields are deliberately ignored rather than migrated; call this
out in release notes. Profile response deadlines and cancellation remain.
Synchronize Tauri/Cargo from App and the CLI Docker fallback from the public
family. Workspace dependency ranges, Helm metadata and schema versions do not
change merely for these versions. Publication, GCP deployment and upstream/provider
qualification remain separate actions.

### Prepared release versions (2026-10-22)

The last version change for every package track is `216625246`. Changes after
that baseline through `4183e5fc5`, plus the pending fixes, prepare:

| Track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.28.1` → `2.28.2` | Build/security dependency fixes and the patched bundled sidecar. |
| Public Core/Node/Evaluations/CLI | `2.22.0` → `2.22.1` | Transitive redirect security fix and Node's CRLF-safe generated-client check; public-family lockstep companions. |
| App executor | `2.14.1` → `2.14.2` | Patched source-bundled Core/Node dependency companion. |
| Documentation site | `2.22.0` (unchanged) | No package-local changes; developer-doc changes alone do not bump the site. |
| Five private Studio Server packages | `1.29.0` → `1.30.0` | Additive compact HA/runtime ownership and drain-aware scaling support, plus rollout, hosted save-conflict and project-settings fixes. |

The [package inventory](PACKAGES.md) separates package-local work from required
release companions. Desktop Tauri/Cargo metadata and the CLI Docker fallback
are synchronized. No dependency range, Yarn workspace lock entry, Helm version
or database schema change is required for this bump. Publication, deployment
and HA qualification remain separate actions.

### Previous prepared release versions (2026-10-20)

All tracks were last bumped in `c71d4b1dd`. Changes through `6e0e9b27e` and the
debugger-information, desktop target-label and cross-surface context-menu
fixes prepare the following release versions:

| Track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.28.0` → `2.28.1` | HA debugger/bundle observation fixes and existing debugger/desktop-label UI refinements. |
| Public Core/Node/Evaluations/CLI | `2.21.0` → `2.22.0` | Node's additive optional debugger broadcast adapter hook; other packages are required family companions. |
| App executor | `2.14.0` → `2.14.1` | Source-bundled Node runtime fix companion; no new sidecar feature. |
| Documentation | `2.21.0` → `2.22.0` | User-facing bundle creation, one-click duplication and non-empty deletion guidance. |
| Five private Studio Server packages | `1.28.0` → `1.29.0` | Adds confirmed non-empty bundle deletion and simplifies duplication; includes authorization, HA replay and UI correctness fixes. |

Desktop Tauri/Cargo metadata and the CLI Docker fallback are synchronized. No
dependency range, Yarn lockfile, Helm version or managed-schema contract change
is required for this version update. See the [package inventory](PACKAGES.md)
for package-local changes versus release companions. Publication, CI and
production deployment remain separate actions.

### Previous prepared release versions — explicit bundles (2026-10-20)

All tracks' latest actual version changes are in `c2e1c3bc3`. The subsequent
explicit-bundle change (`2d39d63ad`) and guarded singleton-validation launcher
correction prepare these compatible minor releases:

| Track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.27.0` → `2.28.0` | Explicit bundle scope, desktop round trips and bundle-only debugger sessions. |
| Public Core/Node/Evaluations/CLI | `2.20.0` → `2.21.0` | Optional explicit workspace manifest/loader4 and Subgraph scope contract; required family companions. |
| App executor | `2.13.0` → `2.14.0` | Source-bundled runtime companion; no separate package-local feature. |
| Documentation | `2.20.0` → `2.21.0` | Explicit bundle lifecycle and portable editing guidance. |
| Five private Studio Server packages | `1.27.0` → `1.28.0` | Explicit bundle storage/duplication/import/export/access/debugging and deployment validation fixes. |

Sync desktop metadata and the CLI Docker fallback; do not change dependency
ranges, Helm metadata or the already implemented schema16 contract just for
versioning. The [package inventory](PACKAGES.md) distinguishes changed workspaces
from release companions. Develop publication/CI is not a GCP deployment or proof
of a mixed-version production upgrade for these new schema16 images.

### Previous prepared release versions (2026-10-19)

Versions below cover committed and pending changes since each track's last
version bump. These are release preparation, not evidence of publication or deployment.

| Release track | Version change | Reason |
| --- | --- | --- |
| Desktop app | `2.26.1` → `2.27.0` | Cross-project deletion warnings, shared bundle debugging and recording-playback improvements, plus compatible UI fixes. |
| Public Core/Node/Evaluations/CLI | `2.19.0` → `2.20.0` | Additive graph call-site and debugger-session APIs, execution metadata and recording creation timestamps. Evaluations and CLI follow the required four-package lockstep contract. |
| App executor | `2.12.0` → `2.13.0` | Bundle-aware debugger integration and runtime retirement/continuity support. |
| Documentation | `2.19.0` → `2.20.0` | User guidance for the new subgraph warnings, bundle debugging and recording behavior. |
| Five private Studio Server workspaces | `1.26.2` → `1.27.0` | New reference-check and recording-family browsing capabilities, with playback, logical creation-time and PostgreSQL query fixes. Bootstrap follows the private product's lockstep contract. |

The public runtime baseline is `27af6beb5`; desktop, app-executor and docs use
`204edeb26`; the Studio Server baseline is `e4baec121`. Compatible new capabilities
make these minor rather than patch releases; no major-version break was identified.
Synchronize the desktop Tauri/Cargo versions from `packages/app/package.json`
using `yarn sync:desktop-version`, and keep the CLI Dockerfile's local-build
fallback aligned with the public runtime family. Existing `workspace:^`
dependencies follow the family versions without hard-coded range changes.
Do not bump Helm chart metadata or the database schema merely for package versions.

### npm trusted publishing

Main-branch npm publishing uses tokenless npm trusted publishing. The workflow
has `id-token: write`, uses npm `11.5.1`, and sets `NPM_CONFIG_PROVENANCE=true`;
it intentionally does **not** receive `NPM_TOKEN` or `NODE_AUTH_TOKEN` from
GitHub Actions. Do not add an npm token secret as a routine fallback.

Configure the following four existing npm packages independently through npmjs.com
**Package settings -> Trusted publishing**:

- `@valerypopoff/rivet2-core`
- `@valerypopoff/rivet2-node`
- `@valerypopoff/rivet2-evaluations`
- `@valerypopoff/rivet2-cli`

Every package configuration must allow the GitHub Actions publisher with these
exact values:

- organization or user: `valerypopoff`
- repository: `rivet2.0`
- workflow filename: `publish-npm-packages.yml`
- allowed action: `npm publish`
- environment: unset (the workflow does not use a GitHub environment)

The package `repository.url` must remain
`https://github.com/valerypopoff/rivet2.0`, and the workflow must remain on a
GitHub-hosted runner. npm validates the configuration only when `npm publish`
runs, so a package-level mismatch appears as a publish failure rather than when
the setting is saved. The workflow deliberately does not call `npm whoami`:
OIDC authentication occurs only for publish operations, and `whoami` cannot
validate it.

#### First publish of a new package

npm only permits trusted-publisher configuration after a package exists. To
introduce a new public package, use a short-lived granular token with scoped
write permission and Bypass 2FA for exactly its first release. Set it only in a
local ignored `.env` or temporarily in the CI secret, publish through
`scripts/publish-npm-packages.mjs`, configure the package's trusted publisher
immediately after it exists, then revoke the token and remove any temporary CI
secret. Do not create a dummy version solely to create the trusted-publisher
setting; bootstrap with the first real lockstep release.

For exceptional local publishing, `scripts/publish-npm-packages.mjs` reads a
repo-root `.env` before it stages packages. A local `NPM_TOKEN=...` entry is
mapped to `NODE_AUTH_TOKEN` and written only to a temporary npm user config
inside the staging directory while `npm view` / `npm publish` run. The temporary
`.npmrc` is removed before the script exits, including when `--keep-stage`
leaves staged packages available for inspection. The repo-root `.env` is ignored
by Git and must not be committed.

### Package staging

[`scripts/publish-npm-packages.mjs`](../scripts/publish-npm-packages.mjs) does
not publish directly from the workspace package directories. It stages clean
temporary package directories containing only package metadata, README/LICENSE
files, and built outputs:

- `dist/cjs`, `dist/esm`, and `dist/types` for `rivet2-core`, `rivet2-node`, and `evaluations`
- `bin` and `dist` for `rivet2-cli`

During staging, internal `workspace:^` dependencies are rewritten to the same
published `^2.x` version. For example, `@valerypopoff/rivet2-node` receives a
normal npm dependency on `@valerypopoff/rivet2-core`,
`@valerypopoff/rivet2-evaluations` receives the same normal npm dependency on core, and
`@valerypopoff/rivet2-cli` receives a normal npm dependency on
`@valerypopoff/rivet2-node`.

The public workspace packages intentionally do not define package-level
`publish` lifecycle scripts. Publishing directly from a workspace package
directory is not supported because those manifests can still contain
workspace-only metadata and dependencies. Always use the root
`scripts/publish-npm-packages.mjs` path, or the GitHub workflow that calls it,
so package manifests are staged and normalized before npm sees them.

## Rolling desktop release feeds

The existing `rename-release-assets.yml` workflow remains responsible for stable aliases on ordinary tagged GitHub Releases. It explicitly skips the two feed tags below, so its post-publication download/re-upload behavior cannot race with the metadata-first desktop feed.

The desktop release workflows now create or update their own dedicated feed release before the Pages metadata is written:

- `rivet-2-stable-feed` stores the current `main` installer build and is not marked as GitHub's latest semver release.
- `rivet-2-developer-feed` stores the current `develop` installer build and is marked as a prerelease.

Each asset name includes the desktop version, source commit suffix, Actions run number, and attempt number. Feed releases deliberately retain historical assets rather than deleting them during automated publishing: this keeps existing Pages metadata valid if a later workflow fails before its Pages deployment. The download page always uses the metadata file rather than guessing a release URL, so the externally hosted filenames do not change the user-facing update or download flow. If feed storage eventually needs pruning, do it as an explicitly approved maintenance operation after verifying that no retained metadata refers to the candidate assets.

## Tauri Build and Packaging

Tauri config lives in [`packages/app/src-tauri/tauri.conf.json`](../packages/app/src-tauri/tauri.conf.json).

### Verified current details

- `beforeDevCommand`: `node ../../.yarn/releases/yarn-4.17.1.cjs prepare:tauri && node ../../.yarn/releases/yarn-4.17.1.cjs start`
- `beforeBuildCommand`: `node ../../.yarn/releases/yarn-4.17.1.cjs prepare:tauri && node ../../.yarn/releases/yarn-4.17.1.cjs build`
- `devUrl`: `http://localhost:5173`
- `frontendDist`: `../dist`
- product name/window title: `Rivet 2`, so installed desktop builds are distinguishable from the older Rivet app
- top-level `version`: the version Tauri uses for installer filenames; it must match `packages/app/package.json`
- the legacy Tauri updater endpoint still exists in the default config, but the app's Settings > Updates flow does not call it
- external binaries include app-executor and bundled `pnpm`
- local native capabilities are in `src-tauri/capabilities/desktop.json`; remote
  pages do not receive them, and HTTP remains HTTPS-only
- the Windows webview retains its HTTPS origin, preserving existing browser storage
- the maintained persisted-scope plugin reads the existing binary scope format;
  the small Tauri 2 port of the window-state plugin retains the old binary format,
  logical sizes and restored 800x600 minimum instead of replacing users' state
- tagged builds produce `v1Compatible` updater artifacts; the prebuilt/Pages
  override explicitly disables updater artifacts and needs no updater keys

### Packaging significance

The app package is not standalone frontend output. Tauri packaging, sidecars, update-check behavior, and shell permissions are part of the build contract. CI workflows that only need installer artifacts can override the bundle targets at build time to avoid updater signing.

Settings > Updates uses the GitHub Pages stable release feed at `https://valerypopoff.github.io/rivet2.0/official-release.json`, the same metadata source rendered by the `/download` documentation page. The `official-release.json` filename is kept as the internal compatibility name for the `main`-branch release feed, but the user-facing site calls it the latest stable release. The app compares the current desktop version and browser-reported operating system against that metadata. It intentionally avoids `@tauri-apps/api/os` so the update check does not require enabling the Tauri OS allowlist. When a newer compatible stable desktop release exists, the toast opens the public `/download` page instead of calling Tauri's signed in-place updater. This keeps update checks working with the current Pages-based installer workflow, which publishes `.exe`, `.msi`, and `.dmg` downloads but intentionally does not publish signed updater bundles.

The current app shell does not mount the old updater modal or Tauri updater event monitor. Update availability is announced directly from `useCheckForUpdate` through a toast with a `Download` action that opens the public download page.

The Pages release metadata includes an explicit `version` field from `packages/app/package.json`, after confirming that Tauri's synced top-level `version` matches it. The app also keeps a fallback parser for existing metadata that only has versioned original artifact filenames, so already-published Pages metadata can still be understood until the next stable release regenerates the file.

Startup checks stay quiet when the stable feed is missing or temporarily unavailable. Manual checks from Settings > Updates show a friendly status such as "No stable release has been published yet" instead of surfacing the stale Tauri `latest.json` error.

The skipped-version notice in Settings > Updates is display-only and uses semantic-version comparison against the installed desktop app version. Keep the stored `skippedMaxVersion` preference intact, but hide the notice when the current installed version is the same as or newer than the skipped version so upgraded apps do not keep showing obsolete skip text.

## Publish Scripts

## `scripts/publish-npm-packages.mjs`

Current behavior:

1. load local `.env` publish authentication when present
2. fail if git tree is dirty, unless `--skip-clean-check` is passed
3. verify the four public package manifests are named correctly
4. require lockstep semver package versions on major version `2`
5. validate required built output exists
6. stage clean temporary npm package directories
7. rewrite internal workspace dependencies to public `^2.x` package ranges
8. skip already-published package versions
9. publish core, node, Evaluations, and cli with `npm publish --access public --registry https://registry.npmjs.org/`

### Operational implication

This script assumes the packages have already been built. It is resumable across
already-published package versions, but it does not version-bump packages or
publish Docker images.

Useful local validation flags:

- `--stage-only`: validate and stage the packages without invoking npm
- `--check-versions`: validate only the public package manifests' lockstep semver
  version; this is safe in a dirty checkout and runs before publishable packages
  are built
- `--keep-stage`: keep the temporary staged package directory for inspection;
  npm auth config is still removed before exit
- `--dry-run`: run `npm publish --dry-run` against the staged package directories
- `--skip-clean-check`: allow validation from a dirty working tree; the main-branch GitHub Actions publish workflow uses this only after it has already verified that the checkout was clean before building generated package artifacts

## Release Process As Implemented

The current effective release flow is:

1. update the four public npm package manifests to the same version; for desktop app releases, `packages/app/package.json` is the source and `yarn sync:desktop-version` updates Tauri/Cargo metadata
2. push to `main` to publish npm packages, update the current stable Windows/macOS installers in the rolling GitHub Release feed, and publish their metadata through GitHub Pages
3. push `app-v*` tag for updater-enabled desktop release drafts when that path is needed
4. let `release.yml` create draft desktop artifacts
5. let the release-page workflows publish the Docusaurus site and both release-feed metadata documents through GitHub Pages

## Known Operational Risks

Visible from the current scripts/workflows:

- npm publishing depends on correct npm scope authentication or trusted publisher configuration
- npm package publishing and desktop release versioning are separate workflows and must be kept intentionally aligned
- app release depends on sidecar and Tauri packaging staying aligned
- build/test coverage is not symmetrical across all packages

## Practical Refactor Guidance

- Keep root build order aligned with runtime/package dependencies.
- If moving or renaming packages, update root scripts, CI workflows, and publish scripts together.
- If changing app-executor packaging, update both Tauri config and release/build assumptions.
- If changing app execution/session code, manual verification should cover both Browser executor mode and Node executor mode in the desktop app, plus at least one multi-consumer path that listens to executor events while the main graph execution UI is mounted.
- Treat docs publish and package publish scripts as operational code that deserves review, not just maintenance glue.
