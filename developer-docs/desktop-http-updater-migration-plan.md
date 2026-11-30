# Desktop HTTP and updater dependency migration

Status: **implemented; release qualification incomplete**.
Prepared and implemented locally November 30, 2026.

## Implementation and qualification record

The dependency, configuration, native/JavaScript bridge and release-script
migration is implemented. No release has been published by this work.

- Selected Tauri **2.12.7**, tauri-build **2.7.6**, API **2.12.5**, CLI **2.12.6**,
  HTTP **2.9.0**, updater **2.14.1**, Rust minimum **1.90**, Cargo resolver **3**.
  The initial 2.13 candidate failed resolution because its GTK 0.19 dependency
  conflicts with the dialog plugin's GTK 0.18 family. The compatible maintenance
  line resolves without changing supported targets.
- The real lockfile now has h2 **0.4.21**, ZIP **9.9.0**, and no Tauri 1 chain.
  A stale `webpki-root-certs 1.0.6` entry in the application lockfile was separately
  updated to **1.0.12** after the real audit caught it; the resolution probe alone
  would not have established this. The compatible **rustix 1.1.6** update also
  removes the existing xattr unsoundness warning. The final unfiltered report has **zero
  vulnerabilities**, with no target/severity/ignore filters. All seven former
  exceptions and their now-unused hardcoded scope checks/fixtures are removed.
  Twenty generic audit-policy tests retain expiry and fail-closed enforcement.
  Four existing informational warnings remain visible: bincode, chrono,
  proc-macro-error and the GTK stack's glib. They are not new vulnerability
  exceptions; this migration does not claim all dependencies are advisory-free.
- Native clients retain OS certificate trust and system proxies without adding
  cookie persistence. The HTTP wrapper preserves binary bytes and JSON/error
  behavior. Filesystem adapters preserve the old tree/write/base-directory
  contracts; hosted browser shims use the new imports without native IPC.
- The maintained persisted-scope plugin uses the same binary schema, filename,
  data-directory owner and path-repair logic. Window-state's upstream replacement
  changes binary/logical sizing to JSON/physical sizing. A minimal Tauri 2 port
  of the existing local plugin instead keeps those formats and repairs intact;
  a fixed v1 binary fixture checks read/write compatibility.
- The public updater key and feed URL are unchanged. Tagged builds retain
  `v1Compatible` archives, while installer-only builds explicitly disable them.
  Both release paths independently validate the app notarization ticket because
  the new upstream notarization helper can ignore a stapler nonzero status.
  Existing bounded retries, signatures, artifact checks and cleanup remain.

Validation: Windows `cargo check`/build, 10 application Rust tests and four
window-state tests pass. The same **14 native tests** also pass on Linux x86_64
with **Rust 1.90.0**, verifying the declared minimum toolchain. The isolated Linux
harness uses a placeholder frontend and omits packaged sidecars; it verifies
native code, not installation or executor packaging. The initial harness lacked
those sidecar assets and failed its resource check; the corrected harness passed
without changing production configuration.

The complete app suite passed **2,969 tests**; the final
resource-directory/closed-window corrections then passed the 20 focused IO and
platform cases. Seven headless browser cases cover the desktop bundle and hosted
editor shortcuts. The isolated real Windows WebView probe passed seven checks:
version, frameless window, Unicode file roundtrip, evaluation-store access,
plain-HTTP scope rejection, HTTPS status and response bytes. The native tests
are now wired into the existing Windows/macOS and tagged Linux CI jobs.

Release-selector and CI contracts pass. The Linux release-shell fixture run
passes 33 tests, with one native-macOS-only case skipped. The immutable Yarn
install, JavaScript audit policy and repository style gate pass. One initial
browser/app-suite attempt overlapped a Core rebuild and failed on missing output
files; serial/prebuilt runs passed without weakening tests or timeouts. These
checks do not establish native macOS/Linux installation or signed update success.
Local reports and lockfile hashes are indexed in the Git-ignored
`artifacts/desktop-tauri2-20261130/qualification.json` receipt.

The November 30 follow-up review corrected two confirmed gaps:

- The HTTP plugin checked the initial URL by default but could follow a redirect
  outside its scope. `plugins.http.scopeRedirects` is now explicitly enabled and
  required by the desktop contract guard. An isolated native Windows test first
  reproduced the bypass, then verified that an allowed redirect still succeeds
  while the forbidden destination receives **zero requests**. This also prevents
  HTTPS-only desktop requests from being redirected to plain HTTP. The test uses
  a separate application identifier and a temporary localhost-only capability;
  the production HTTPS scope is unchanged.
- Failed webview creation discarded native string errors. The existing error
  decoder now preserves string, `message` and nested `error` payloads. A regression
  test exercises the actual Tauri JavaScript bridge for these failures and a
  subsequent successful creation, including the retained HTTPS window origin.

Follow-up native evidence is in
`artifacts/desktop-tauri2-review-20261130/`. The follow-up passed 11 focused
platform tests, seven headless browser cases, the production frontend build,
the normal Windows native build, lint and the CI/documentation guards. These
checks do not replace the installation, update or performance gates below.

An adjacent plugin-download review reproduced loss of the installed plugin when
metadata retrieval or the replacement download failed. The loader now completes
the download and checks its HTTP status before removing the installed copy.
Non-200 archives are rejected before archive writes or extraction. Four focused
tests cover metadata failure, HTTP failure, transport failure and successful
replacement/initialization. Existing extraction and installation safeguards and
the release qualification requirements remain in place.
The adjacent review passed all 15 selected plugin/platform tests, the headless
desktop-bundle browser case, frontend/native builds and lint. Its logs are under
`artifacts/desktop-tauri2-adjacent-review-20261130/`.

Remaining release gates: native installation/update/data-continuity runs on all
supported targets, final-key signature checks, actual macOS signing/notarization,
desktop timing comparison and successful hosted workflows. Before publication,
select an app version newer than the installed baseline and run the existing
version-sync tooling. This work has not published or bumped a release version.
Do not publish based solely on local checks.

## Outcome and recommended approach

Move the desktop shell from Tauri 1 to supported Tauri 2 packages and maintained
HTTP/updater plugins. Remove the vulnerable dependency chains and then remove
their seven audit exceptions. Keep expiry enforcement for any future exceptions;
removing vulnerable dependencies is what ends these recurring renewals.

This is a desktop compatibility migration, not a new update experience or a
Studio Server change. Keep the existing platform wrappers and application
behavior. Prefer the maintained updater over a Rivet-owned installer or a fork
of Tauri 1. Do not force incompatible h2/ZIP versions into Tauri 1, disable HTTP
or updating, or make permanent ignores.

The [November 30 review](./rust-audit-review-2026-11-30.md) records the former
exceptions. Their expiry was not extended; the affected dependencies have been
replaced and those exceptions removed. Installed v1 clients still need an update.

## Verified pre-migration starting point

- Desktop app: `2.40.0`; Cargo Tauri `1.8.3`; JavaScript API/CLI use the v1 line.
- Native HTTP resolves through reqwest `0.11.27`, Hyper `0.14.32`, h2 `0.3.27`.
  The updater also brings Windows ZIP `0.6.6` into the lockfile.
- The reviewed fixes require h2 `>=0.4.16` and ZIP `>=9.0.5` to cover all seven
  findings. A major version label alone is not proof of a clean resolved graph.
- `src/utils/loadDesktopPackagePlugin.ts` uses native HTTP for npm JSON and binary
  tarball downloads. It then uses native files, tar extraction and the pnpm
  sidecar. Changing just the HTTP import does not qualify this complete path.
- Settings > Updates uses Pages metadata and opens the public download page.
  Separately, native updater support remains enabled and `app-v*` releases build
  signed updater archives. Preserve both contracts without adding automatic
  installation to Settings.
- Branch desktop releases build Windows and both macOS architectures. The tagged
  updater workflow additionally builds Linux x86_64 and aarch64. Linux therefore
  belongs in the updater qualification even though branch Pages builds omit it.
- The native crate declares Rust `1.89`. It vendors persisted-scope and
  window-state plugins, including saved-path repair and restored-window minimums.

Public registry metadata checked November 30 provided these **initial candidates**.
The resolved maintenance versions in the implementation record above supersede
this candidate list:

| Package                        | Candidate | Relevant constraint                                  |
| ------------------------------ | --------- | ---------------------------------------------------- |
| `tauri` / JavaScript API / CLI | `2.13.0`  | Rust crate requires Rust 1.92                        |
| `tauri-build`                  | `2.8.0`   | Requires Rust 1.92                                   |
| Rust/JavaScript HTTP plugin    | `2.9.0`   | Rust plugin allows reqwest `^0.12.16`                |
| Rust/JavaScript updater plugin | `2.14.1`  | Rust plugin allows reqwest `^0.13`, Windows ZIP `^9` |

Sources: published [Tauri](https://crates.io/crates/tauri/2.13.0),
[tauri-build](https://crates.io/crates/tauri-build/2.8.0),
[HTTP plugin](https://crates.io/crates/tauri-plugin-http/2.9.0) and
[updater plugin](https://crates.io/crates/tauri-plugin-updater/2.14.1) metadata.
These packages were not yanked when checked. The 2.13/2.8 candidates failed the
GTK compatibility check; the selected 2.12/2.7 graph was resolved and audited in
the real application. Cargo and Yarn lockfiles record its checksums. Two
compatible reqwest versions are acceptable; do not add an HTTP abstraction or
fork merely to unify them.

## File ownership

All paths below are repository-relative.

| Owner                       | Files                                                                                                                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency/config migration | `packages/app/package.json`, `yarn.lock`, checked-in Yarn cache, `packages/app/src-tauri/{Cargo.toml,Cargo.lock,build.rs,tauri.conf.json}`; new capabilities under that native directory |
| Native bridge and plugins   | `packages/app/src-tauri/src/{main.rs,evaluation_store.rs,plugins.rs,project_bundle.rs}`, `packages/app/src-tauri/vendor/tauri-plugin-{persisted-scope,window-state}/`                    |
| JavaScript adaptation       | `packages/app/src/utils/platform/`, `packages/app/src/utils/loadDesktopPackagePlugin.ts`; change consumers only where their contract requires it                                         |
| Version/build preparation   | `scripts/sync-desktop-version.mjs`, `packages/app/scripts/prepare-tauri.mjs`, `.github/desktop-prebuilt.conf.json`, `scripts/ci/desktop-web-artifact.mjs`                                |
| Packaging and publication   | `.github/workflows/{build,desktop-release,release}.yml`, `.github/scripts/publish-tauri-updater-manifest.mjs`, release-assets/Pages scripts, macOS DMG/stapling/sidecar verifiers        |
| Required checks             | `scripts/checks/{check-desktop-shell-contract,check-ci-workflows,check-rust-audit-exceptions}.mjs`, their maintained tests, `scripts/ci/desktop-build-evidence.mjs`                      |
| Exception removal           | `security/rust-audit-exceptions.json`, `packages/app/src-tauri/.cargo/audit.toml`                                                                                                        |
| Documentation               | This plan, `developer-docs/BUILD-AND-CI.md`, the dated audit review                                                                                                                      |

## 1. Establish feasibility before the full migration

1. Save the current locked dependency trees/features and unfiltered audit report.
   Record a known-good installer/updater baseline for each supported platform;
   do not assume every installed desktop is the current source version.
2. In a temporary Cargo resolution fixture, combine the candidate Tauri/build
   crates, required maintained plugins and Rivet's native dependencies. Include
   the real intended features and all platform dependencies. This fixture is
   read-only with respect to feeds, installers and user data; it is not a second
   application or a permanent test framework.
3. Resolve a deterministic lockfile, inspect all h2, reqwest, Hyper and ZIP
   identities/consumers/features, and run an unfiltered fresh RustSec audit.
   Resolve patched versions within supported ranges, including ZIP `>=9.0.5`
   and h2 `>=0.4.16` wherever h2 remains. Inspect every version, not just the
   first reverse-dependency result. Include build and inactive-target packages
   because the repository audits the complete lockfile.
4. Verify the minimum Rust version required by the selected, resolved graph
   (1.90 for the maintenance line selected here), native platform prerequisites
   and matching JavaScript packages. Do not infer
   availability from an upstream development branch or the word `latest`.
   Compare minimum supported OS/WebView2/WebKit versions with the distributed
   desktop baseline. A newly unsupported OS requires an explicit compatibility
   decision before migration; do not silently drop existing supported users.
5. Record a short decision: selected packages/toolchain, clean audit, features,
   target constraints and any compatibility blockers. Remove the temporary
   fixture after retaining the receipt.

**Gate:** a supported, resolved dependency graph removes all seven findings with
no new ignored vulnerability. If not, stop before broad API migration and identify
the exact remaining upstream constraint. Assess a maintained replacement or a
small upstream fix at that point; a custom updater/fork is not the default plan.
Do not treat this fixture as proof that the real migrated application is clean.

## 2. Characterize behavior before replacing APIs

Keep tests at their existing owners. Add missing behavioral cases rather than a
parallel suite that repeats already covered UI journeys.

- Extend platform tests for native detection, lazy imports, window listeners,
  relaunch, paths and update metadata. Browser/hosted runs must keep working
  without native modules or permissions. Preserve listener disposal and page
  unload cleanup; v2 event targeting must not duplicate or lose callbacks.
- Add a focused HTTP-adapter/plugin-download test covering JSON success,
  non-200/404, malformed JSON, binary byte preservation and transport failure.
  Record the actual timeout, redirect, proxy and certificate behavior of the
  current native client. Preserve supported semantics rather than inventing
  cancellation or retries the application does not currently provide.
- Retain native tests for evaluation-store transactions/legacy import and the
  patched SQLite runtime, project-bundle containment and plugin tar extraction.
  The desktop evaluation database is independent of retired Server SQLite
  storage; replacing it is outside this migration.
- Capture representative v1 user-state fixtures: localStorage/IndexedDB,
  recent projects/settings, saved filesystem scopes, window state, installed
  plugins and evaluation data. Use disposable copies, never personal secrets.
- Extend existing release-selector tests for v1-compatible archives/signatures,
  all platform keys, ambiguity/wrong-architecture rejection, and preservation of
  the prior `latest.json` if replacement upload fails.

**Gate:** new characterization checks pass on the unchanged v1 implementation,
or a baseline limitation is explicitly recorded. Do not silently change behavior
to make a migration test pass.

## 3. Migrate the shell through the existing platform boundary

1. Upgrade Cargo and JavaScript Tauri dependencies together, add only plugins
   actually needed, and regenerate both lockfiles and the checked-in Yarn cache.
   Use immutable-install verification afterward. Set the native MSRV to the
   selected supported minimum and make CI/cache keys reflect it.
2. Use the official CLI migration as a starting aid, then manually review the
   generated config, imports and capabilities. Keep this desktop-only; do not
   add a mobile library/application restructuring.
3. Preserve the bundle identifier `com.valerypopoff.rivet2`, product/binary names,
   executable identity, install destinations, updater public key and native data
   directories. Adapt `sync-desktop-version.mjs` to v2's config layout while
   keeping package/config/Cargo versions consistent. Preserve MSI upgrade
   identity and test NSIS upgrades so the new installer replaces the installed
   application instead of creating a second installation.
4. Explicitly retain the existing Windows production HTTPS webview origin for
   the main window and every dynamically created application window. Test actual
   v1-to-v2 data continuity. The default origin change can otherwise hide
   localStorage, IndexedDB and cookies even with the same bundle identifier.
5. Adapt `core`, `http`, `fs`, `dialog`, `path`, `shell`, `app` and `window`
   wrappers. Keep their public contracts where possible. In particular, map the
   v2 HTTP `Response` to the existing `{ data, status }` contract and binary byte
   shape; do not pass v1 options blindly into the new Fetch-style API.
6. Map existing native operations into local-window capabilities. Include npm
   HTTPS metadata/tarball requests, native commands, chosen files, companion
   `.rivet-data`, manifest-listed bundle members, app data and the approved
   app-executor/pnpm/git/npm command paths. Preserve current supported scope
   semantics without granting native APIs to external pages or adding broader
   access. Check redirect destinations against the selected HTTP plugin's scope
   rules. Keep TLS validation and HTTPS requirements.
7. Replace the vendored plugins with maintained equivalents only after comparing
   behavior and on-disk formats. Existing `.persisted-scope` and `.window-state`
   files must remain usable. Carry forward only necessary format adapters and
   the saved-path repairs, Windows decoration exclusion and 800x600 restored
   minimum. Avoid destructive rewrites; test restart and interrupted migration.
8. Port native menu/window APIs while retaining the macOS App/Edit menu behavior,
   focused-editor Undo/Redo/Cut/Copy/Paste/Select All, Windows frameless controls,
   global shortcuts and current window/event cleanup.
9. Retain exact sidecar arguments, cwd, output/exit/error handling and process
   cleanup. Exercise plugin download → tar extraction → pnpm install → plugin
   initialization, plus app-executor project-bundle execution.

The [official migration guide](https://v2.tauri.app/start/migrate/from-tauri-1/)
documents the API/config changes and the Windows `useHttpsScheme` compatibility
option. The [HTTP plugin guide](https://v2.tauri.app/plugin/http-client/) covers
its client and scoped permissions. Review Rivet's actual operations after using
the migration tooling; successful compilation does not establish parity.

**Gate:** the real application resolves the clean graph, native tests and adapter
tests pass, and user-state fixtures survive an actual upgrade and restart.

## 4. Preserve signed updates across the transition

1. Keep the same updater public key and existing private signing key. Bind the
   current CI secrets to v2's `TAURI_SIGNING_PRIVATE_KEY` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` environment variables; do not print keys,
   regenerate them, or put them into config, fixtures or logs.
2. Use `bundle.createUpdaterArtifacts: "v1Compatible"` in updater-enabled builds
   until legacy-client compatibility is established. Keep installer-only Pages
   overrides explicitly installer-only; those jobs must continue to build
   without updater secrets. Never introduce an updater UI/event monitor solely
   because the plugin offers one.
3. Keep the existing `latest.json` URL and architecture-specific keys. Verify the
   publisher accepts the selected v2 compatibility artifacts: Windows `.msi.zip`,
   each macOS `.app.tar.gz`, both Linux `.AppImage.tar.gz`, and their matching
   signatures. Retain exact-one selection, post-matrix publication and restoration
   of the previous manifest on failed replacement. Do not expose a partially
   built release as the latest update.
4. On isolated fixtures, verify invalid/missing signatures, tampered/truncated
   downloads, TLS/transport failure, wrong platform/architecture and interrupted
   downloads leave the installed application/data intact. Use fixture keys there;
   qualify the final artifacts against the real public key in the controlled
   release environment.
5. Test both v1 → first migrated release and migrated → subsequent migrated
   release, as well as installer-over-existing-install and fresh install. Include
   paths with spaces/non-ASCII characters. Verify restart, retained user data,
   sidecar termination and a usable application after failure/cancellation where
   the updater supports it. An old-client download still runs that old client's
   vulnerable transport; only upgrading the installed app removes its old code.

Use the maintained [updater documentation](https://v2.tauri.app/plugin/updater/)
for signing and compatibility artifacts. Switching to v2-only artifact formats
is a later, separately justified cleanup, not part of this security fix.

**Gate:** signed native updates and installer upgrades work across the supported
matrix without losing state, changing trust keys or advertising incompatible
artifacts. A mocked successful signature check is insufficient.

## 5. Update CI, audit policy and packaging together

- Adapt both the branch reusable desktop workflow and the tagged release
  workflow. Keep Windows, native Apple Silicon/Intel macOS and tagged Linux
  x86_64/aarch64 coverage. Update Linux WebKit/system prerequisites for the chosen
  Tauri version; do not drop targets to get a green build.
- Keep the prebuilt frontend verification and before-build preparation contract,
  packaged-executor tests, native sidecar architecture checks, macOS secure
  signing timestamps, notarization and stapling. Preserve existing runner choices
  and timeouts. Do not use a security migration to introduce experimental runners.
- Adapt source-shape contract checks to v2 APIs while retaining their behavioral
  invariants. Update CI change/path selectors and source/package allowlists for
  new capabilities and plugin files. Retain exact producer run/attempt/SHA/artifact
  verification, branch freshness and cancellation/recovery rules.
- Once the **real** lockfile has a fresh clean unfiltered audit, remove the seven
  IDs from both the exception JSON and Cargo ignore list together. Remove obsolete
  Tauri-1-specific dependency pins and scope fixtures from the checker/tests.
  Keep generic exception validation, expiry, stale/new-finding rejection,
  unfiltered-report integrity, empty-policy/clean-report acceptance and scanner
  exit-status handling. Update the dated review to record actual resolution.
- Keep both audit passes. A clean complete report with zero exceptions must pass;
  an injected new finding, filtered/inconsistent report or unexpected scanner
  exit must still fail. Existing informational-warning policy is not broadened.

Dependency changes and their matching policy/config/test updates belong to the
same integration change. Do not merge a lockfile that invalidates the existing
scope approval while leaving the old policy behind, or remove an exception while
the vulnerable graph remains. Characterization tests can land independently;
the migration remains a draft until the combined checks pass.

## 6. Validation and release evidence

Run focused tests while iterating, then one complete relevant pass on the final
unchanged tree. Build/package serially when sharing a resource-constrained local
machine. Do not restart Studio Server load studies for this desktop-only work.

| Gate                  | Required evidence                                                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependencies/security | Real locked trees/features; fresh unfiltered report with none of the seven findings and no new ignored vulnerability; configured audit; JavaScript audit; immutable Yarn install/cache  |
| Platform adapters     | Existing platform tests plus new HTTP/plugin cases; native detection and browser fallback; menu/event/listener cleanup                                                                  |
| Native Rust           | Locked `cargo check` and `cargo test` on native target runners, including evaluation DB, bundle/extractor and retained plugin compatibility tests                                       |
| Browser regression    | Required headless repository Playwright runner; desktop-bundle bridge and hosted editor/shortcut cases selected from the maintained suite; inspect failure artifacts                    |
| Installed desktop     | Packaged native HTTP requests, plugin installation, open/save/reopen a project/bundle, evaluation history, sidecar execution/cleanup, shortcuts/window controls and state after restart |
| Updates/installers    | Previous-client → migrated → next-release checks, final signature verification and failure cases, all five tagged platform keys; installer upgrades/fresh installs                      |
| Publication           | Both developer/stable installer paths and a controlled updater draft; correct version/architecture/signatures; no partial or mixed-source feed                                          |

Use existing entry points, adapting expectations rather than creating duplicate
runners. Representative commands from the repository root:

```powershell
# Use the repo-pinned Yarn executable and the selected supported Rust toolchain.
node .yarn/releases/yarn-4.17.1.cjs install --immutable --immutable-cache
yarn test:app
yarn test:style
yarn security:audit
yarn workspace @valerypopoff/rivet-app run build
node scripts/checks/check-ci-workflows.mjs

# Run on each corresponding native runner; do not claim cross-checking is native execution.
cargo check --locked --manifest-path packages/app/src-tauri/Cargo.toml
cargo test --locked --manifest-path packages/app/src-tauri/Cargo.toml

$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
yarn studio-server:ui:observe desktop-project-bundle.spec.ts hosted-editor-search-shortcuts.spec.ts
```

Run the unfiltered/configured Cargo audit using the existing two-pass workflow,
preserving scanner exit codes and complete JSON. Once all findings are removed,
the unfiltered command must itself succeed. Browser mocks establish shared UI
behavior, not native capabilities, signatures or installer compatibility.

Compare startup, a representative native HTTP/plugin download and desktop
execution against the baseline on the same machine. Investigate repeatable
regressions or new unbounded work; no need for a broad statistical benchmark
program. Keep Server runtime/image behavior unchanged and verify the final diff
does not introduce a dependency from Server execution into desktop plugins.

Before release, record source SHA, toolchain, exact locks, audit DB revision,
test outcomes, each native artifact/signature, old/new client versions, data
continuity, and hosted workflow conclusions. An installer build is not a tested
update. Local success is not a green hosted run.

## Delivery sequence and completion criteria

1. Feasibility receipt and baseline/characterization tests.
2. One reviewed integration change for shell, HTTP/updater, data compatibility,
   packaging and the corresponding zero-exception policy cleanup.
3. Qualification fixes only where failures establish real problems; update this
   plan and `BUILD-AND-CI.md` with supported toolchains/configs and receipts.
4. After release authorization, validate developer artifacts, then stable and
   tagged updater artifacts through their existing guarded paths. Do not publish
   experimental metadata to the live feed during development. Keep the previous
   verified installers, feed contents and disposable user-data backups available
   for recovery; reverting a commit does not downgrade installed desktops.

The migration is complete only when the real shipped desktop graph is clean,
all seven exceptions are gone, the supported native update/install matrix and
state-preservation checks pass, and required hosted workflows succeed. Existing
installed v1 clients remain on their old dependencies until users upgrade.
Future newly disclosed vulnerabilities can still require maintenance; this work
eliminates the current recurring exceptions, not future security reviews.

Stop and report a concrete blocker if supported dependency resolution is not
clean, persisted state cannot be preserved, update trust/format compatibility
fails, or native qualification is unavailable. Do not weaken audit, signing,
scope, artifact or cancellation protections to meet the expiry date.
