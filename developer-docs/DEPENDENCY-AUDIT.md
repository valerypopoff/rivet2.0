# Dependency audit policy

Run the checks for each affected dependency graph. The [Build workflow](../.github/workflows/build.yml)
runs JavaScript and Rust audits. [Container checks](studio-server/container-security.md)
inspect the built images separately. The [bundled pnpm binaries](../packages/app/sidecars/pnpm/README.md)
have their own provenance and checksum checks.

## JavaScript

```sh
yarn install --immutable --immutable-cache
yarn check:pnp:fresh
yarn security:audit
```

Keep the lockfile, tracked cache, `.pnp.cjs` and `.pnp.loader.mjs` in sync.
Use `yarn why -R <package>` to identify the callers. Prefer a compatible
fixed release. If a package is patched, exercise the affected call paths
and review the patch again when changing the resolution. Check the version
and behavior of the actual consumer, including nested copies.

The docs toolchain still uses older CSS selectors with the patched `domutils`
and `parse5` releases. The [compatibility patch](../.yarn/patches/domutils-npm-4.1.2-compat.patch)
re-exports node predicates from `domhandler` for those selectors. When updating
them, try removing the patch and run the Cheerio regression in
`scripts/checks/dependency-security-regressions.test.mjs` and
`yarn workspace docs run build` to verify rendering and search indexing.

[The checker](../scripts/checks/check-dependency-audit.mjs) rejects critical
findings. A high finding requires an unexpired entry covering the advisory,
package and immediate dependents in [the exception file](../security/dependency-audit-exceptions.json).
Unused entries and newly exposed dependents fail. Scope tooling exceptions
to their exact `workspaceOwners`. The checker resolves transitive ancestry
offline, including deduplicated references. Review whether a dependency can
also reach runtime code.

Audit reports fail closed on unknown severity, malformed finding rows, error
diagnostics, signals and unexpected child exit codes. Yarn's normal exit 1 for
findings and its explicit `No audit suggestions` info record are supported; a
partial report followed by an error must never become a passing audit. Exceptions
require real `YYYY-MM-DD` calendar dates, not dates JavaScript rolls into the next
month. Regression fixtures cover these boundaries alongside expiry, critical
findings and unreviewed consumers.
The audit child suppresses Node runtime warnings (not security advisories) so
unexpected stderr also blocks certification, even if stdout contains valid rows.

Run the [dependency regressions](../scripts/checks/dependency-security-regressions.test.mjs)
when changing HTTP redirects, credential handling, development launchers or
frontend dependencies. `yarn test:style` includes these tests. Keep redirects
inside the permitted destination scope and check that credentials survive
only the intended requests.

## Desktop Rust

Run the same sequence as the Rust audit job. Use the pinned audit tool
from the workflow. The first command runs from the repository root so the
desktop ignore list cannot hide findings from the policy check.

```sh
report=$(mktemp)
status=0
cargo audit --json --file packages/app/src-tauri/Cargo.lock > "$report" || status=$?
case "$status" in
  0|1) ;;
  *) exit "$status" ;;
esac
node scripts/checks/check-rust-audit-exceptions.mjs --audit-report "$report" || exit 1
(cd packages/app/src-tauri && cargo audit --no-fetch)
```

Keep [Rust exceptions](../security/rust-audit-exceptions.json) aligned with
[the desktop audit configuration](../packages/app/src-tauri/.cargo/audit.toml).
Each exception needs an advisory, affected packages, scope, reason, owner
and expiration date. Inspect the full advisory report even if the configured
audit passes. Warnings and vulnerabilities have different meanings.

For a dependency repair, compare the Cargo manifest and lockfile, check
that the affected chain actually changed and build the relevant desktop
targets. Preserve the [Tauri capability and updater contracts](BUILD-AND-CI.md#tauri-build-and-packaging).
Record any remaining exception in its policy file. Keep audit output and
per-run inventories in CI artifacts.
