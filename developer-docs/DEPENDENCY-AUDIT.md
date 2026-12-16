# Dependency audit policy and October 2026 triage

## Current container follow-up — 2026-10-25

The historical reviews below remain evidence, not current exceptions. The
JavaScript exception file is now empty. `http-cache-semantics` moves to **4.3.0
with the same zero-lifetime revalidation patch retained**; unpatched 4.3.0 still
fails the prohibited cache-reuse cases. This minor also hardens Vary matching;
its release number alone is not the fix for CVE-2026-93748.

The package managers inside the containers have independent dependency trees.
Their 4.3.0 cache-policy copies receive that same fix with exact original/patched
SHA-256 checks, real shared/serialized/public cache assertions and an in-image
receipt. Unknown source bytes block the build. npm's bundled Undici is separately
updated to 6.29.1 without changing its major or replacing the remaining npm
dependency tree. The real final-image non-root tests exercise npm/pnpm offline
installation as well as esbuild's transform/plugin APIs and Zod conversion.

`webpack-dev-middleware` resolves 7.4.6 within the existing major. Its actual
compiler-backed regression rejects traversal through a non-slash-terminated
publicPath while retaining ordinary asset resolution. See
[container security](studio-server/container-security.md) for image/compiler
pins, precise fixture exclusions and local scan evidence. No ignore file or
container finding exception was introduced.

Run `yarn security:audit` before committing dependency changes. High/critical
findings are blocking unless their exact advisory, package and immediate dependent
have a current documented exception in `security/dependency-audit-exceptions.json`.
Critical findings cannot be waived; new dependents and expired/unused exceptions
still fail. Do not broaden exceptions to every consumer of a package.

Tooling-only exceptions should also list exact `workspaceOwners`. The audit resolves
their offline `yarn why -R <dependent> --json` ancestry, including Yarn's deduplicated
references, and rejects any newly reachable workspace even if the immediate npm
dependent is unchanged. Missing or malformed ancestry fails closed. The two October
exceptions below use this additional constraint; older exceptions retain their
existing immediate-dependent policy. Review owners again when changing dependency
paths; workspace ownership alone is not proof that a use remains build-time-only.

Audit reports fail closed on unknown severity, malformed finding rows, error
diagnostics, signals and unexpected child exit codes. Yarn's normal exit 1 for
findings and its explicit `No audit suggestions` info record are supported; a
partial report followed by an error must never become a passing audit. Exceptions
require real `YYYY-MM-DD` calendar dates, not dates JavaScript rolls into the next
month. Regression fixtures cover these boundaries alongside expiry, critical
findings and unreviewed consumers.
The audit child suppresses Node runtime warnings (not security advisories) so
unexpected stderr also blocks certification, even if stdout contains valid rows.

## 2026-10-04 follow-up

- `braces` advisory 1240992 / [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm):
  3.0.3 is still the latest npm release. The audited `chokidar@3.5.3` path belongs
  to Docusaurus and executor build tooling (`esbuild-plugin-copy`), not Rivet
  request-time project execution. Watch patterns must remain repository-controlled;
  never feed remote/user-controlled glob patterns into these watchers.
- `http-cache-semantics` advisory 1240991 /
  [GHSA-ch52-4w7c-c8xp](https://github.com/advisories/GHSA-ch52-4w7c-c8xp):
  the audited `cacheable-request@10.2.14` path comes only from Docusaurus's
  update-notifier public npm metadata lookup, through latest-version, package-json
  and got. It is not an authenticated, cross-user server cache.

Both exceptions expire **2026-10-10**. They accept those reviewed tooling paths
temporarily; they do not claim the vulnerable packages are fixed or waive runtime
use. Reassess the paths and available upstream fixes before expiry.

An apparent new release is not proof of remediation. `http-cache-semantics@4.3.0`
was published on October 4 and blocked by Yarn's one-day minimum-age gate. The
registry archive's SHA-512 integrity and `index.js` were checked against its exact
upstream commit `b1d4bd682fbab0252985de45219f4e7497c0067c`. Synthetic shared-cache
policies for Set-Cookie and proxy-revalidate responses still returned
`satisfiesWithoutRevalidation: true` with `max-stale=999999`, despite `maxAge() === 0`.
It was therefore not installed, and the age gate remains unchanged. Test the
actual prohibited cache-reuse cases before removing the exception; merely moving
beyond an advisory's version range is insufficient.

## 2026-10-06 MCP SDK remediation

The Node package requires `@modelcontextprotocol/sdk` **1.32.1 or newer within
1.x**, and the lockfile resolves that patched version. This raises the published
package's dependency floor as well as fixing workspace/CI installations; a root
Yarn override alone would not protect npm consumers. No exception was added.

- [GHSA-6qxp-vccf-f47h](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-6qxp-vccf-f47h)
  (audit 1241339) fixes OAuth credentials being sent to a server-selected issuer
  in 1.31.0. Rivet's default `NodeMCPProvider` constructs HTTP transports without
  an `authProvider` and does not persist OAuth tokens or client credentials.
- [GHSA-22jm-h49p-29qw](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-22jm-h49p-29qw)
  fixes experimental task/session isolation in 1.32.0. Rivet's provider is a
  client and does not create an MCP server or `taskStore`.

If OAuth support is added later, pin trusted authorization issuers, preserve
`issuer` on saved credentials, and bind pre-registered credentials to their issuer.
An SDK upgrade alone does not secure bundled providers without `expectedIssuer`
or previously saved credentials without `issuer`; see the upstream advisory.
Do not weaken the audit gate based on the current provider's limited exposure.

Keep the generated PnP map and checked-in Yarn cache archives synchronized with
the lockfile: CI uses `yarn install --immutable --immutable-cache`. The SDK's new
compatible `@hono/node-server` dependency is included in that cache update.
Verify with that immutable install, `yarn security:audit`, Node package builds,
and the MCP provider tests.
This dependency-only change requires no UI or Kubernetes rehearsal.

## 2026-10-21 redirect and development-server remediation

The `develop` Build run for `f922f4263` failed its JavaScript audit on four newly
reported findings, not compilation or the HA protocol tests. The fix uses the
upstream patches, without adding exceptions or weakening the blocking gate:

- Resolve all `follow-redirects` consumers to **1.16.1**, including Gentrace's
  Axios dependency and the older documentation proxy path. This fixes
  [GHSA-q3jh-wrc6-jgq8](https://github.com/advisories/GHSA-q3jh-wrc6-jgq8) and
  [GHSA-8r9p-f939-6h3c](https://github.com/advisories/GHSA-8r9p-f939-6h3c): array-form
  headers and custom sensitive names containing regex metacharacters must not
  leak credentials across hosts.
- Resolve Docusaurus/webpack's `launch-editor` to **2.14.2** and require **Vite
  6.4.6 or newer within 6.x** in both desktop and hosted-web manifests. This
  floor also covers the network-exposed development server vulnerability
  reported by npm advisory 1253286. Vite embeds
  its editor launcher, so updating the standalone transitive package alone does
  not fix both development servers. These address
  [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm).

`scripts/checks/dependency-security-regressions.test.mjs` exercises real
loopback-only redirects through Gentrace's actual Axios dependency with object
and array headers, asserting cross-host stripping, direct/same-origin credential
preservation and literal (not regex) matching of custom sensitive names. One
server handles all paths; local address lookup avoids DNS dependencies, cleanup
is registered before binding, and request/test timeouts bound regressions.
It also calls the documentation launcher's Windows argument validator directly
(never a shell/editor) and checks both Vite consumers stay on the patched 6.x
line. These join the normal `yarn test:style` gate. Verify with the focused audit
tests, `yarn security:audit`, an immutable install/cache, frontend builds and
headless hosted UI checks. Keep `.pnp.cjs`, `.pnp.loader.mjs`, `yarn.lock` and the
tracked cache archives synchronized; no GCP deployment or rehearsal is needed.

The follow-up full Windows gate also exposed a false stale-client failure caused
solely by Git's CRLF checkout. The Node client's freshness comparison normalizes
physical line endings only, with regressions that keep changed JavaScript and
escaped string newlines blocking. No generated browser code was changed.

## CI test contracts

`yarn test:style` continues rejecting new production-source-reading tests. Static
Compose/proxy contracts live in the repository verifier; runtime bootstrap failures
are covered by the browser observer. A local `test-style: fixture-read:` annotation
is appropriate only when reading test-owned generated artifacts, serialized project
fixtures or published documentation assets, never production implementation text.

Node output-selection/replay tests must expect Core's scalar
`control-flow-excluded` marker for an entirely pruned split output, with an undefined
value. Executed sibling outputs remain ordinary arrays. The repeated-loop test
checks both cases, fresh child identities and the serialized replay round-trip;
do not reintroduce a fabricated `control-flow-excluded[]` type.

Generated Graph Builder policy assets must also be refreshed after changing LLM
node defaults: `yarn check:graph-builder-policy --write`, then inspect the diff and
run `yarn test:style`. The October follow-up regenerated the two model nodes with
explicit default `errorOnNon200: true` and `catchRequestFailed: false`; prompts,
connections and model behavior were not changed.
