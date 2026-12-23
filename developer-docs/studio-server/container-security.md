# Container vulnerability checks

Image scans cover the final operating system, installed packages and bundled
tools. Run the [workspace audits](../DEPENDENCY-AUDIT.md) separately.
The [image workflow](../../.github/workflows/studio-server-images.yml) defines
the platform matrix. [The scanner](../../scripts/ci/scan-container-images.mjs)
owns the pinned scanner image, inventory and assessment rules.

## Release gate

- Each main image job scans the immutable digest returned by its build and
  records sanitized reports for that service, run and attempt. A scan failure
  prevents that job from handing the digest to the manifest job. All four
  components must succeed before the workflow can publish `images.json`.
- Proxy and web scan both Linux amd64 and arm64. API and executor scan amd64.
- Trivy 0.76.1 is itself digest-pinned. It runs in a temporary non-privileged,
  read-only-root container, without the Docker socket. Registry credentials are
  passed as environment variables, not command-line values or reports.
  The container explicitly uses the invoking Linux user's UID/GID (10001:10001
  on Windows). Linux callers must be non-root. Bind-mounted scratch, reports and
  cache directories retain host ownership: the scanner image's default root user
  cannot write runner-owned directories after all capabilities are dropped.
  Do not fix that failure by restoring capabilities, running privileged or making
  the root filesystem writable.
- Both OS and language packages are analyzed. All severity levels are retained;
  **every High or Critical finding blocks promotion**, even without an available
  fix. There is no broad ignore file, `--ignore-unfixed`, or allow-failure path.
  Existing JavaScript/Rust audits remain mandatory independently.
- Scanner/download/parse failures, empty OS inventories, image/architecture
  mismatch, end-of-life OS and a vulnerability database older than 48 hours all
  fail closed. Repository/ambient Trivy configuration and ignore files are not
  consulted. The scanner updates its database normally; cache age is checked
  after scanning, not assumed from a successful exit code.
- Sanitized JSON inventories, findings, assessment and terminal result are uploaded on
  failure as well as success (30-day retention), separately per service/run/
  attempt. Assessments record scanner digest, analyzed image ID/platform, source
  image or archive hash, time and database metadata. Do not upload the cache,
  archives, credentials, raw reports or scratch directories. Image ENV/history is
  removed before a report becomes uploadable, including when assessment fails.

If a finding blocks release, inspect the package, installed/fixed version and
vendor advisory; update the owning dependency/base and rescan. A scan outage or
unfixed finding is not permission to disable the gate. No existing exception
mechanism silently applies to container findings. Reports are point-in-time
evidence, not proof that every future vulnerability is known.

## Where to fix a finding

| Finding | Owner and verification |
| --- | --- |
| Base OS, proxy or system libraries | Check the final stage of the affected [Dockerfile](../../deploy/studio-server/images/), including its digest and package floors. Rebuild each affected architecture and rerun proxy, DNS and TLS checks when applicable. |
| Workspace dependency | Trace its consumer and lockfile resolution. Verify the installed package in the final image. Test the affected runtime path before pruning or replacing anything. |
| Package-manager dependency | Inspect global npm, pnpm and their nested packages as well as workspace dependencies. API and executor need the managers for runtime libraries. |
| Compiled binary | Check the binary shipped by the final stage, including embedded Go modules. Regenerate the pinned build inputs and checksums as a unit. |

### Runtime packaging

When a BusyBox advisory affects Alpine, check `busybox`, `busybox-binsh`
and `ssl_client` together in the final API, executor, proxy and web stages.
Raise the affected minimum versions in each `apk add` command. This invalidates
the cached layer even if the base digest stays the same. Verify the installed
versions and scan every platform in the image matrix.

The proxy and web jobs run on ARM64 so that a missing Alpine 3.24 ARM64
security update can be compiled natively. If the repository lacks BusyBox
`1.37.0-r35`, the [build helper](../../deploy/studio-server/images/lib/build-busybox.sh)
checks a pinned Alpine aports archive and uses Alpine's recipe to verify and
build the patched sources. The runtime verifies those three local packages
offline with the build's temporary public key. The normal package floors
and vulnerability scans still apply. No build key is installed in the image.
When raising the minimum, use the source commit from the patched package's
`c:` field in Alpine's matching stable `APKINDEX`. Verify the recipe's
`pkgver`, `pkgrel` and security fixes. Update the helper's commit, archive
SHA-256 and APK names together with the proxy and web install checks.
Once the signed ARM64 index provides the fix, remove the helper and its two
build stages and return the image jobs to the default runner.

The [shared image helpers](../../deploy/studio-server/images/lib/) own package
manager hardening. The tar adapter checks the exact supported consumers and
source hashes before changing their stream API calls. Keep archive integrity,
path containment, link rejection and native-header checks intact. A new
consumer or version needs a fresh compatibility check.

The API and executor omit npm's classic template wizard, including `npm init -y`.
It loads `init-package-json` and the [promzard evaluator](https://github.com/advisories/GHSA-fc4x-77cm-c82f).
Provide a package.json directly for runtime installs. The
[image helper](../../deploy/studio-server/images/lib/remove-npm-init-template.mjs)
checks the pinned packages and command source before removing both dependencies.
The command remains registered for help and external initializers. On npm
upgrades, recheck the dependency chain and retire the helper and its smoke
assertion when the bundled implementation is safe. Rebuild and scan both
images and keep the non-root pack and installation tests enabled.

Keep runtime glob removal scoped to verified build-only dependencies. Test
the actual package exports after pruning, including browser, executable and
type targets. Reject linked roots, symlinks, junctions and unexpected
contents before modifying a staging tree. Exercise runtime installs as a
non-root user, including the cache and temporary directories they need.

### Report validation and publication

Require a package inventory with real names and valid versions on each
result. A Go main module can omit its version. Reject malformed vulnerability
IDs, package names or installed versions. Use sanitized failing assessments
to diagnose the blocker. Keep the scan result separate from the registry's
digest acknowledgment.

## Local verification

Use Docker Desktop's Linux engine. No GCP context, production connection or paid
environment is needed. Use a new output directory for every scan; stale reports
cannot be reused after a command fails.

```powershell
$ErrorActionPreference = 'Stop'
$work = New-Item -ItemType Directory -Force -Path "artifacts/container-security/$([guid]::NewGuid())"
$archive = Join-Path $work.FullName 'proxy.tar'
$report = Join-Path $work.FullName 'proxy-scan'
yarn test:container-security
if ($LASTEXITCODE) { throw 'Container tests failed' }
docker build --pull --platform linux/amd64 -f deploy/studio-server/images/proxy/Dockerfile -t rivet-security-local/proxy:check .
if ($LASTEXITCODE) { throw 'Proxy build failed' }
docker image save --output $archive rivet-security-local/proxy:check
if ($LASTEXITCODE) { throw 'Archive creation failed' }
node scripts/ci/scan-container-images.mjs --archive $archive --platform linux/amd64 --output $report
if ($LASTEXITCODE) { throw 'Image scan failed' }
```

Remote mode accepts `--image repository@sha256:... --platform linux/amd64` instead of
`--archive`. CI mode uses `--image repository@sha256:... --service proxy --source-sha <40-char-sha>`
and derives all required platforms. Archive scans bind evidence
to the archive SHA-256 and analyzed image ID, not a tag.

The default cache is `artifacts/container-security-cache`; `--cache <directory>`
can reuse a local database across sequential scans. Do not share one writable
cache between concurrent scanner processes. Each GitHub matrix runner has its
own checkout/cache. Scratch uses test-owned disk, not a small tmpfs: database
download/extraction can exceed hundreds of MiB. Cleanup targets only the recorded
scanner container ID after matching its operation label. Reports remain local
under ignored `artifacts/`.

Run the existing real regressions after changing NGINX:

```powershell
node deploy/studio-server/scripts/verify-trusted-client-proxy.mjs
node deploy/studio-server/scripts/verify-vm-nginx-tls.mjs
node deploy/studio-server/scripts/verify-proxy-dns.mjs
```

The TLS fixture requires OpenSSL on PATH (Git for Windows supplies it under
`C:/Program Files/Git/usr/bin`). DNS verification invokes the repository's
`studio-server:ui:observe` runner headlessly through the test proxy. The DNS
fixture closes each control connection after responding. The proxy exercises
pooled application requests, address replacement and active WebSockets.

These probes exercise the disposable test stack. [Release verification](release.md)
checks the selected images and the target environment.
