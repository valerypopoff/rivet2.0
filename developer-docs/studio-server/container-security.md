# Container vulnerability checks

Runtime images are a separate dependency boundary from Yarn and Cargo. Passing
those audits does not certify NGINX, Alpine libraries or binaries copied into a
container. Build Images now requires `scan-images` before promotion, alongside
the existing functional, migration and HA gates. Scanning does not deploy anything.

## Qualification BusyBox floor: December 2, 2026

Tooling publication `46856766122` failed its fresh scan on CVE-2026-140044:
the pinned Node/Alpine base contains `busybox`, `busybox-binsh` and `ssl_client`
at `1.37.0-r31`. Installing unrelated APK packages does not upgrade these
already installed copies. Both qualification runtime stages now explicitly
require `>=1.37.0-r32`, also invalidating their cached APK layers. A disposable
container using the exact pinned base upgraded all three packages to `r32` and
retained working shell and Node startup. The complete janitor image also passed
the real bundled idle-pass probe as its non-root runtime user. Repository policy checks retain these
floors; final actor and janitor scans remain required. This tooling-only repair
does not change application images or authorize a production deployment.
The application-reuse classifier explicitly treats this independent janitor
Dockerfile as tooling, like the qualification actor. Both still need their own
fresh scans and exact-source publication. Application Dockerfiles, shared
runtime dependencies and the embedded autoscaler remain rebuild-required inputs.

## Application BusyBox floor: December 2, 2026

Main image build `46925286260` exposed the same CVE-2026-140044 in the
application proxy: both amd64 and arm64 scans found `busybox`, `busybox-binsh`
and `ssl_client` at `1.37.0-r31`. The earlier qualification-only correction
did not update the four application runtime stages. Their pinned Alpine bases
retain those packages unless the install command explicitly upgrades them.

API, executor, web and proxy now require the same `>=1.37.0-r32` floor as the
actor and janitor. This also invalidates each affected runtime APK layer. The
existing repository guard covers all six runtime stages, so an omitted image
is rejected before building. Pinned base images, non-root users, package-manager
handling, routing, process supervision and the mandatory architecture-specific
final-image scans remain unchanged. This is an application-image correction;
qualification-only tooling publication cannot repair it.

The expanded guard rejected the unpatched API runtime before the Dockerfile
changes. Afterward the guard and all 31 container-security tests passed. The
exact Node base upgraded all three packages from `r31` to `r32` and still ran
Node 24.22.1. A rebuilt amd64 proxy also contains `r32`, retains UID/GID 10001,
starts NGINX 1.30.7 and generates its forwarding include successfully. Fresh
hosted scans of every final image and published architecture are still required.

## OpenSSL image floors and janitor WebSocket pin: December 2, 2026

The first migration build's fresh proxy scan found CVE-2026-124709 in
`libcrypto3` and `libssl3` (`3.5.9-r0`) on both architectures. The pinned Node
runtime base contains the same vulnerable revisions. All six shipped runtime
stages now require `libcrypto3>=3.5.9-r2` and `libssl3>=3.5.9-r2`, invalidating
those cached APK layers. The current Alpine repository supplied `3.5.10-r0`
in the local pinned-base installation check. Final-image scans remain mandatory.

The janitor installs its one WebSocket dependency outside Yarn. Its inline
version now matches the audited workspace `ws 8.23.1`. The repository contract
checks that match and the runtime OpenSSL floors, so a clean Yarn audit cannot
hide either separate dependency boundary. No scan exemption or deployment
safeguard was changed.

The same image run found `cross-spawn 7.0.6` inside pnpm's separate global
installation (CVE-2026-137199). The API image checks that expected original copy
before replacing it with `7.1.2`; it does not change pnpm or its existing
source-integrity guards. Final-image verification checks the installed version,
a real spawned process and the existing offline package-install journey.

## Package-manager tar boundary: December 2, 2026

Tooling publication `46789193556` failed against the refreshed vulnerability
DB because separately installed npm bundled `tar 7.5.22` (CVE-2026-140252).
The workspace tar update does not replace global package-manager copies. The API/executor
also use that npm version, so their retained runtime package managers need the
same fix; removing npm there would break runtime library installation.

The first correction pinned both global package managers to tar 7.5.21.
The later main image run `46929858681` exposed new advisories affecting that
version as well. The API contained two copies (npm and pnpm); the executor
contained npm's copy. The final pin is **tar 8.0.4**, with no scan exception.

The pinned npm 11.21.1 and pnpm 10.34.8 versions still use tar 7's stream API.
`package-manager-tar-consumers.mjs` adapts the eight known callers to tar 8's
public web-stream/async API before shipping the Linux image. It verifies exact
original and resulting source hashes; unexpected callers, package identities
or redirected files stop the image build. Archive options, pacote integrity,
path containment, link rejection and native-header checksum/rollback owners
remain intact. The root and child package metadata record the actual tar version.
No replacement parser, manager major upgrade or application execution path is
introduced.

`verify-package-manager-tar.mjs` runs under the final image's non-root user.
It checks real offline npm/pnpm package installation, npm archive metadata and
filtered diffs, executable modes, ignore-file handling, link/path containment
and rejected integrity. A generated loopback Node-header server exercises both
managers' native-header download/checksum/extraction paths, rollback after bad
checksums or truncated archives, and local archive installation. It uses no
registry or live infrastructure. The same probe runs during every image build.

The qualification actor only needs npm during compilation and build validation.
Afterward it omits npm and npx entirely; a non-root final check proves the pinned
Yarn still works. The API/executor retain their corrected package managers.
Fresh image scans and ordinary functional gates remain mandatory; no exception
or scanner suppression is added. This repair requires new application images,
but does not authorize deploying them to production.

## Documentation development server WebSocket dependency (December 5, 2026)

The Docusaurus development server uses SockJS through webpack-dev-server. Its
direct driver and the copy used through faye-websocket must both resolve to
`websocket-driver 0.8.3` or a later compatible, reviewed version. The December 5
audit flagged 0.8.2 under [GHSA-mxfr-rg9v-vp3c](https://github.com/advisories/GHSA-mxfr-rg9v-vp3c)
and [GHSA-pgmr-8h6h-x8vv](https://github.com/advisories/GHSA-pgmr-8h6h-x8vv).
The patch cleared Yarn's package age requirement. Verify both paths with
`yarn why -R websocket-driver` and run `yarn security:audit`. No audit
exception or package age override is needed.

## JavaScript dependency refresh: December 2, 2026

The fresh audit on main blocked staging-migration delivery. The scoped refresh
uses `cross-spawn 7.1.2`, `http-proxy-middleware 2.0.12`, `websocket-driver 0.8.2`,
`websocket-extensions 0.3.0`, `ws 8.23.1` and `tar 8.0.4`. No audit exception was
added. The newer quarantined websocket-driver release was not admitted.

The tar major version requires two compatibility changes:

- The legacy restore inspector now pulls parser events inside a Node pipeline.
  Entry/path/link/count/expanded-byte checks still precede extraction; pipeline
  errors destroy the input/decompressor and reject restoration.
- The pinned node-gyp patch supplies its checksum stream as tar's `input` rather
  than treating extraction as a writable stream. The pinned tar patch uses
  descriptor-based `fs.futimes` because Yarn's current `FileHandle.utimes` throws
  `Method not implemented`. It preserves timestamps without reopening paths or
  weakening extraction checks. ESM and CommonJS use the patched readable entry
  points. Remove these compatibility patches only after their upstream support
  is verified with the existing restore and native-header-install checks.

Fresh Yarn audit and focused restore, runtime-library and WebSocket regressions
passed locally. A real node-gyp header download, checksum check and extraction
also passed. Final image scans, normal hosted tests and qualification remain
required before publication. The user approved this security publication as a
prerequisite to staging migration, but **did not authorize a production rollout**.

The relevant advisories are [tar](https://github.com/advisories/GHSA-25mm-r35j-6hgm),
[ws](https://github.com/advisories/GHSA-37g9-w4hg-h9qr),
[cross-spawn](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) and
[websocket-driver](https://github.com/advisories/GHSA-v674-7268-hvqh).

## Alpine XML update (November 30, 2026)

Main Build Images `46333075874` rejected the qualification actor because its
cached APK layer still contained `libxml2 2.13.9-r3`. The current scan found
six High-severity issues, including CVE-2026-11979, whose fixed Alpine revision
is `2.13.9-r5`. The actor and proxy now require `libxml2>=2.13.9-r5`, and the
repository contract requires that floor in both runtime install layers.
Changing the install instruction invalidates the old cached layer; the
High/Critical scan remains mandatory and no exception was added.
See the [Alpine 3.24 package index](https://pkgs.alpinelinux.org/packages?arch=x86_64&branch=v3.24&name=libxml2).

The rebuilt amd64 qualification toolchain and proxy contain `libxml2 2.13.9-r5`
and passed the unchanged Trivy policy with zero High/Critical findings. The
toolchain also passed its real verifier. Full final-image and both-architecture scans remain
required in the replacement Build Images workflow.

## Registry publication recovery (November 30, 2026)

Build Images `46340708370` passed both qualification-image scans and then GHCR
rejected the actor push with `unknown blob`. This is separate from vulnerability
policy; the registry's internal reason was not established. Publication now
retries that exact exit-1 response at most twice, after one and two seconds,
without rebuilding or retagging different content. Each attempt rechecks the
tag's image ID against the admitted archive. Re-uploading those identical image
blobs is idempotent. Authentication failures, timeouts and combined/unknown
diagnostics are not retried. The final immutable digest acknowledgement and
matching local repository-digest checks still gate the publication receipt.
Deterministic regressions cover recovery, retry exhaustion, refusal of other
errors, changed image identity and a mismatched final receipt.

## Alpine XML and font libraries (November 22, 2026)

The [proxy scan](https://github.com/valerypopoff/rivet2.0/actions/runs/44955294272/job/137004350908)
found `libxml2 2.13.9-r2` on both amd64 and arm64 (CVE-2026-86144). The
[qualification actor scan](https://github.com/valerypopoff/rivet2.0/actions/runs/44955294272/job/137002454530)
found the same library and `libfontenc 1.1.9-r0` (CVE-2026-109908). Both images
were updated to require `libxml2>=2.13.9-r3` in their APK install layer (superseded
by the November 30 floor above). The actor also requires
`libfontenc>=1.1.10-r0`. Raising these floors makes cached vulnerable layers
ineligible for reuse. The platform-specific artifact scans still gate promotion.

## Go and NGINX security updates: November 19, 2026

Build Images reported [CVE-2026-97054](https://pkg.go.dev/vuln/GO-2026-6859)
in the Go standard library linked into esbuild, Helm and kubectl. API, executor
and qualification actor builds now use the same digest-pinned Go 1.27.4
compiler. The esbuild JavaScript API, Helm and kubectl upstream versions and
locked module graphs retain their existing compatibility. Verify both esbuild
entry points and the actor's reported Go versions before scanning the final
images.

The proxy scan also reported six NGINX findings on amd64 and arm64. The proxy
and its local and regression images now use NGINX 1.30.7 Alpine, which includes
the fixes listed in the [NGINX advisories](https://nginx.org/en/security_advisories.html).
Scan the final proxy on both architectures. Existing APK floors still apply.

## Runtime glob packages: November 18, 2026

The November 18 pinned image scan reported CVE-2026-112366 for the installed
`picomatch` 2.3.2 and 4.0.5 copies. The
[GitHub advisory](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)
was later withdrawn, and the unused Yarn audit exception was removed. Image
scans use their own advisory data and packaging verifies the runtime boundary.

API and executor images therefore omit the reviewed unused `picomatch` and
`micromatch` packages from their runtime copies. `check-runtime-glob-scope.mjs`
enforces that the SDK, CLI, App Executor and execution-server dependency graph
does not depend on them. Builders retain their complete dependency tree.
Managed Code-node library releases are separate and are not pruned.
The qualification actor also omits the installed copies after its final web
build, including workspace-local modules. Its source, committed dependency
archives and exact-source verification remain intact. The dependency-scope
gate also follows Evaluations and the locked Playwright runner; offline actor
preflight continues to exercise the actual browser journey and retained video.

`remove-runtime-build-globs.mjs` checks exact package names/versions, validates
the owned copy before removal, never follows workspace/dependency links and
preserves normalized parent timestamps. It handles hoisted and nested modules;
workspace-local copies pass through the same rule during runtime staging.
The separate `runtime-dependency-copy` Docker stage keeps dependency installation
and compilation caches independent of this packaging policy. Repository contracts
reject pruning the builder or shipping its unpruned copy. Fixture tests preserve
other dependencies, source copies, hardlinks and external links and reject changed
versions before deletion. Final exact-image functional probes and unchanged
High/Critical scans remain required before publication.

The complete-image scan additionally found `picomatch` 4.0.4 inside npm's
`tinyglobby` and 4.0.7 inside pnpm's bundled modules. These global package-manager
trees are separate from workspace dependencies and must be inventoried too.
Both come from node-gyp's Windows-only `.sln`/`.mk` discovery. Linux native builds
take its unchanged make path. `remove-package-manager-windows-globs.mjs` checks
the pinned npm/pnpm/node-gyp versions and exact source hashes, makes that Windows
import lazy, removes its Linux-copy dependency declaration and deletes the whole
unused parser packages. It preserves package versions and writes a source-patch
receipt under `/opt/rivet`; it never runs against managed Code-library releases.
Changed versions, source bytes or escaped paths reject the image build.

API, executor and the qualification toolchain apply this specialization after
installing their global managers. The final-image probe loads each native-build
module without the removed parser and still performs offline npm/pnpm installs.
Validate real Linux addon builds and complete final-image scans before release;
a scan of only the workspace lockfile or selected package fixtures is insufficient.

This addresses the installed node-gyp copies reported by the scanner. pnpm's
standalone CLI also embeds older glob code inside its JavaScript bundle, which
is not inventoried as a separate package. It handles administrator-selected
installation/workspace configuration rather than Rivet workflow inputs, and is
not rewritten by this platform omission. Reassess that bundle when upstream
provides a fix; a green package inventory does not certify all embedded code.

Local patched copies of the exact failed API/executor candidates and the rebuilt
qualification-toolchain target passed the unchanged pinned High/Critical scan.
Offline installs passed; npm and pnpm also installed, compiled and loaded a real
Linux native addon in a test-only compiler image. These checks do not replace
the complete source-bound actor and final candidate image gates in main CI.

## Git package floor: November 12, 2026

[Build Images 43113173680](https://github.com/valerypopoff/rivet2.0/actions/runs/43113173680)
passed the application, API and all three browser shards, but its
[API scan](https://github.com/valerypopoff/rivet2.0/actions/runs/43113173680/job/130838760168)
found `git` and `git-init-template` at `2.54.0-r0`, blocked by
CVE-2026-105437, CVE-2026-111760 and CVE-2026-114466. These are six package
findings for three advisories. The later HA assembly failure followed skipped
prerequisites after this scan; promotion stayed blocked. The cancelled develop
push runs were separate from this main-branch image failure.

[Git 2.54.1](https://raw.githubusercontent.com/git/git/v2.54.1/Documentation/RelNotes/2.54.1.adoc)
contains the security fixes. Both API stages that install Git and the
qualification toolchain now require `git>=2.54.1-r0` and
`git-init-template>=2.54.1-r0`. The explicit floors change the Docker package
layers and refuse older packages; `apk --no-cache` alone does not invalidate a
cached Docker `RUN`. Require the matching init templates explicitly rather
than assuming that installing Git fixes every related package.

The workflow-policy check guards each of these installation stages separately.
Keep Git for existing repository/plugin operations, preserve the pinned base
images and High/Critical policy, and scan rebuilt final images.

Local rebuilds of the API image and `qualification-toolchain` target both passed
strict amd64 scans with zero High/Critical findings. Both contained Git and init
templates at `2.54.1-r0`. Embedded native-runtime and Helm/kubectl checks, plus an
offline Chromium render, passed. Local toolchain validation does not replace the
source-bound qualification actor's normal CI scan. This repair changes no
application data or schema and deploys nothing.

## Pinned NGINX and October 2026 update

The production Dockerfile, development Compose proxy and real proxy regression
fixtures use NGINX **1.30.7 Alpine**, pinned to the official multi-platform digest
`sha256:bef154735288bc38d99fac41ae63730684bcc661503673a04a0f9bc526ba8598`.
The former 1.27.5 pin predates the October 14 fixes for CVE-2026-15176,
CVE-2026-93479, CVE-2026-95101, CVE-2026-97629 and CVE-2026-97205, as well as
earlier fixes. Configuration prerequisites still matter; do not equate a version
match with a demonstrated exploit. See the [upstream advisories](https://nginx.org/en/security_advisories.html).

The final Rivet proxy requires `brotli-libs>=1.2.1-r0`. An earlier proxy scan
found 1.2.0-r1 affected by CVE-2026-111497. The APK floor applies independently
of the NGINX patch version.
The stock development/test image reference is not a release qualification;
scan the final production image, including its added packages. Version/digest
consistency is guarded by the workflow-policy check in `test:style`.

The proxy also requires `curl>=8.23.0-r0` and `libcurl>=8.23.0-r0`. The
October 26 CI inventory found both at 8.22.0-r0, blocked by
[CVE-2026-92392](https://curl.se/docs/CVE-2026-92392.html), an HTTP/2-upload
use-after-free fixed upstream in 8.23.0. These are two package findings for one
advisory, not two independent vulnerabilities. An unversioned `apk add curl`
does not refresh an already cached Docker layer when repository packages change.
Raising these minimums invalidates the package-install layer; the build refuses
older repository packages on either architecture. Keep curl for the existing proxy configuration
refresh/health paths; do not remove it, disable HTTP/2 globally, suppress the
finding or weaken the High/Critical gate to make publication pass.

The proxy and API runtime images also require `libexpat>=2.10.0-r0`.
The November 3 image scan found cached Alpine `libexpat 2.9.0-r0` blocked by
CVE-2026-117610 and CVE-2026-118370 in the proxy (both architectures) and API.
Alpine publishes the patched [2.10.0-r0 package](https://pkgs.alpinelinux.org/package/v3.24/main/x86_64/libexpat).
The explicit floor invalidates the cached runtime package-install layers. The
qualification toolchain passed that November 3 scan and needed no package-layer change then.
Preserve the scanner policy and verify the final images; a successful application
test does not waive OS findings.

The November 11 [proxy scan](https://github.com/valerypopoff/rivet2.0/actions/runs/42931262586/job/130233844998)
found cached `libxslt 1.1.43-r3` on both architectures, blocked by CVE-2026-87636
and CVE-2026-9947. The final proxy now requires `libxslt>=1.1.43-r4`, the patched
[Alpine 3.24 package](https://pkgs.alpinelinux.org/package/v3.24/main/aarch64/libxslt).
Changing the explicit package floor invalidates the cached install layer and
requires the available fix on amd64 and arm64. Keep the pinned NGINX version and
the existing High/Critical policy; scan the rebuilt final images. The
[qualification actor scan](https://github.com/valerypopoff/rivet2.0/actions/runs/42931262586/job/130231314131)
found the same package and findings through Chromium's dependencies. Its
`qualification-toolchain` stage requires the same floor; refreshing only the
proxy would leave tooling publication blocked. Both floors are guarded by the
workflow-policy check. The downstream
HA assembly failure in that run followed skipped prerequisites after this scan,
not a failed Kubernetes rollout. No staging or production deployment had begun.
Local rebuilds and strict scans of both proxy architectures and the exact
`qualification-toolchain` target returned zero High/Critical findings. NGINX on
both architectures, the rebuilt toolchain checks, Chromium rendering and five
headless UI smoke tests passed. The complete source-bound actor still requires
its normal CI scan before publication; the toolchain check does not replace it.

## Release gate

- Each image-build lane resolves its completed candidate tag to an immutable
  digest and immediately scans all of that service's architectures. Reused
  proxy images also receive a fresh scan. The component receipt binds the image,
  service, source SHA and pinned scanner; the same run/attempt owns its artifact.
- After the candidate manifest is assembled, `scan-images` downloads those
  receipts and runs `verify-container-scan.mjs`. It verifies the manifest's source
  SHA against `GITHUB_SHA`, requires the exact platform set, and reassesses the
  sanitized reports against every declared immutable digest. A producer's success
  or `passed: true` alone is insufficient; wrong identities, incomplete evidence,
  stale scans/databases and altered assessments fail closed. Kind and promotion
  still require this final gate. This separates scan scheduling from the release
  decision without weakening the vulnerability policy.
- Proxy and web scan both Linux amd64 and arm64; API and executor scan amd64.
  Workflow validation compares this coverage with the actual build matrix.
  An architecture cannot be added to publication without extending the scan.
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

## Local verification

Use Docker Desktop's Linux engine. No GCP context, production connection or paid
environment is needed. Use a new output directory for every scan; stale reports
cannot be reused after a command fails.

```powershell
node .yarn/releases/yarn-4.17.1.cjs test:container-security
docker build --pull --platform linux/amd64 -f deploy/studio-server/images/proxy/Dockerfile -t rivet-security-local/proxy:nginx-1.30.7 .
docker image save --output artifacts/container-security/proxy.tar rivet-security-local/proxy:nginx-1.30.7
node scripts/ci/scan-container-images.mjs --archive artifacts/container-security/proxy.tar --platform linux/amd64 --output artifacts/container-security/proxy-scan
```

Create the archive's parent directory first. Native command failures must stop
the sequence; in PowerShell check `$LASTEXITCODE` after each command. Remote
mode accepts `--image repository@sha256:... --platform linux/amd64` instead of
`--archive`. CI mode uses `--manifest ... --service proxy --source-sha <40-char-sha>`
(or `GITHUB_SHA`) and derives all required platforms. Archive scans bind evidence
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
pooled application requests, address replacement and active WebSockets. These tests do not
reload the running local app or production. Local validation is not a production
deployment or provider qualification, and this dependency update requires no
database schema or object-storage migration.

## Historical baseline before remediation — 2026-10-25

These initial blocking results are historical. The final local results below
supersede them; they are retained to show what the remediation actually changed.

The patched final proxy was built and scanned on amd64 and arm64 with the pinned
scanner and database updated at `2026-10-25T07:10:41Z`. Both returned zero
vulnerabilities. The unmodified upstream amd64 base returned one High finding
(`brotli-libs` CVE-2026-111497); installing its published fixed package removed it.
This is also a real negative test of the new release-blocking assessment.

The fresh API image returned **499 findings, including 203 High/Critical**.
Those 203 instances represent 64 distinct CVE IDs, not 203 independent flaws.
Its Alpine OS packages were clean; findings came from shipped language packages
and bundled Go binaries, including six architecture-specific esbuild binaries.
These are image inventory findings, not a claim that each CVE is reachable by a
public Rivet request. Third-party packages currently remain available to plugins
and Code nodes, so deleting them as apparent build-only baggage could break
existing functionality. The container gate deliberately remains blocking; a
separate dependency/runtime-packaging remediation is needed before promoting
this image set. Do not waive the findings merely because the proxy is now clean.

The amd64 web image also returned 91 findings, including 27 High/Critical
instances representing 25 distinct CVEs. These are separate from functional
acceptance: the strict scan correctly exits nonzero while the proxy's real
auth/header, WebSocket, TLS/101 MiB upload and DNS/browser recovery checks pass.

The final local platform coverage was:

| Runtime image | Platforms scanned | Total findings per platform | High/Critical instances | Distinct blocking CVEs |
| ------------- | ----------------- | --------------------------: | ----------------------: | ---------------------: |
| Proxy         | amd64, arm64      |                           0 |                       0 |                      0 |
| Web           | amd64, arm64      |                          91 |                      27 |                     25 |
| API           | amd64             |                         499 |                     203 |                     64 |
| Executor      | amd64             |                         518 |                     191 |                     53 |

Five lean scanner regressions (including the actual CLI's startup-failure/stale
receipt check), the complete structural/style lane, workflow-policy guards,
documentation links and diff hygiene passed locally. The real proxy fixtures
passed all three configurations' DNS outage/address recovery and auth/header/
WebSocket behavior; the image phase also passed the headless repository browser
observer through the proxy. Both proxy binaries reported `nginx/1.30.6`.
The High/Critical scan failures above are intentional release blocks, not passing
security checks. No GitHub workflow was dispatched or production resource changed.

Reports and build/functional logs are local under `artifacts/container-security/`.
Generated archives and reports are not committed. These results do not change
the version running in production.

## Follow-up remediation

The table above records the pre-remediation inventory, not the current release
candidate. The follow-up keeps the strict scanner policy unchanged:

- API, executor and static web use the same digest-pinned Node **24.22.1 Alpine**
  base. Executor/web no longer inherit end-of-life Node 20 and its older OpenSSL
  and package-manager dependency trees. This changes the server container runtime,
  not desktop's supported OS or project/recording formats.
- API retains npm (**11.21.1**, same major as the Node 24 base) and pnpm
  (**10.34.8**, same major as before); executor retains npm for dynamic runtime
  libraries and restore preparation. The static web server does not install
  packages at runtime, so only its unused npm/Yarn installations are omitted.
  Do not remove package installation from the graph-capable containers.
  Production Compose source builds point to this same web Dockerfile rather than
  the historical `compose/docker/Dockerfile.web` (Node 20 plus a separate `serve`
  installation). That old file is retained only for historical migration inputs;
  it is not the production build path or a qualified release image.
  npm 11.21.1 still bundles Undici 6.29.0; replace only that dependency with
  **6.29.1** (which has no dependencies), retaining the rest of npm's installation.
  Do not reinstall npm's entire development dependency tree to accomplish this.
- The six esbuild platform packages retain **0.25.12**, its source and JavaScript
  API. Their Go runtime is rebuilt with digest-pinned **Go 1.27.4**, using Go's
  module checksum database. Both the platform binary and npm's executable copy
  are replaced. The compiler/source-version policy is checked against the root
  resolution. This avoids combining a security fix with an esbuild API migration
  or raising native desktop requirements. No compiler is copied to final images.
  The compiler runs on `BUILDPLATFORM`; `TARGETARCH` selects the final npm CLI
  copy. Previously that copy was hard-coded to x64, which mismatched ARM64 builds
  even though the JavaScript API could select its separate ARM64 package. The
  image probe now checks the CLI's ELF machine type against `process.arch` and
  executes `--version`, in addition to exercising the JavaScript API. The build
  uses a Go compilation cache and rejects unsupported target architectures.
  This does not add ARM64 API/executor publication or provider qualification.
- `webpack-dev-middleware` stays on major 7 and resolves **7.4.6**. A regression
  uses the actual documentation compiler/middleware and checks normal assets and
  traversal through a non-slash-terminated `publicPath` (CVE-2026-76844).
- `zod-to-json-schema` accidentally publishes `dist-test-v3`/`dist-test-v4`, each
  containing obsolete Zod installations. Only those unexported fixture roots are
  excluded, including nested/scoped and workspace-local copies. Real converter
  entry points, Zod runtime dependencies, declarations, licenses and unrelated
  dependency tests/assets remain available. Unexpected package identities/versions,
  exported fixture paths and symlinked fixture roots fail closed rather than being pruned.
  This includes browser/bin/import and versioned type entry points, not only
  main/module/exports. Both fixture roots are validated before either is removed;
  an unexpected file or link leaves the other root intact. A fixture-free outer
  converter does not prevent inspection of nested converter dependencies.
  The supplied dependency root itself must also be a real directory: passing a
  symlink/junction now fails before traversal, rather than pruning its target.
  This prevents a linked staging root from modifying source dependencies.

Do not replace the existing `http-cache-semantics` Yarn patch with **unpatched**
4.3.0 merely to escape an advisory version range. That upstream release still
permits security-zeroed cache reuse; see [the source review](../DEPENDENCY-AUDIT.md).
The updated Yarn resolution uses 4.3.0 **with the existing fix retained** and
removes the now-unused advisory-version exception. npm/pnpm's independent 4.3.0
copies receive the same fix, not a version-label change. The build requires exact
reviewed source SHA-256 before and after modification and saves the receipt at
`/opt/rivet/cache-security-patches.json`. Unrecognized source fails closed.
The actual cache-behavior regression must pass for every installed package-manager
copy as well as the documentation consumer. A version-only scan is insufficient
evidence that this flaw is fixed.

The API/executor Dockerfiles run `verify-runtime-dependencies.mjs` against the
final filesystem as UID 10001. It tests real esbuild TypeScript transformation
and plugin bundling, the actual autoevals/Zod converter dependency, and offline
npm/pnpm installation from a temporary local fixture. BuildKit mounts this test
read-only; it and its generated fixtures are not shipped. These checks complement,
not replace, the candidate-image API/auth/recording smoke and browser acceptance.

### Lower-severity inventory is not an all-clear

The repaired executor still reports **52 Medium, 10 Low and 5 Unknown** finding
instances. They remain in the JSON and are not ignored or relabeled. The scan
gate blocks High/Critical; passing it does not mean zero known
vulnerabilities. In particular:

- The CSV prototype-pollution advisory requires `columns` and
  `group_columns_by_name`. Rivet's dataset/evaluation importers parse row arrays;
  the evaluation importer validates the header against its current field schema.
  Do not enable grouped object records without revisiting that dependency.
- The qs findings include non-default comma/array-limit and stringify behaviors.
  API form-body parsing uses `extended: false`, not that parser configuration.
  This is not a blanket claim about every query-parser or future consumer.
- Hono/Node-server findings belong to the MCP SDK's server-side dependencies;
  Rivet's MCP provider is a client, not a Hono server. Build/style tools and CSS
  parsers also remain available because dynamically authored Code/plugins can
  resolve installed packages. Removing them wholesale is not a compatible fix.
- Five Unknown entries repeat the Windows-only `x/sys/windows.NewNTUnicodeString`
  issue (CVE-2026-39824) in Go module inventories. These images execute Linux
  binaries, not Windows syscalls. Cross-platform package payloads were retained,
  not silently deleted; this is not native-Windows qualification.

Other Medium/Low entries still require consumer-specific review before invoking
the affected APIs with untrusted data. None is given a global "not affected"
waiver here. The focused remediation closes the confirmed release blockers and
the independently reproduced cache flaw; it does not certify arbitrary plugin
code or promise that every lower-severity advisory is harmless. Keep the full
inventory for subsequent dependency maintenance rather than forcing incompatible
major upgrades simply to obtain a zero-count report.

### Initial remediated qualification — 2026-10-25

All final platform scans pass the **unchanged** High/Critical gate using Trivy
0.76.1 and database `UpdatedAt=2026-10-25T07:10:41.872962161Z`:

| Image    | Platforms    | Previous High/Critical | Final High/Critical | Final total findings |
| -------- | ------------ | ---------------------: | ------------------: | -------------------: |
| Proxy    | amd64, arm64 |                      0 |                   0 |                    0 |
| Web      | amd64, arm64 |                27 each |                   0 |                    0 |
| API      | amd64        |                    203 |                   0 |                   67 |
| Executor | amd64        |                    191 |                   0 |                   67 |

API/executor each have the lower-severity breakdown described above. Their final
image IDs are `sha256:91845d06c3dca2fac7d266d0200b743c89cd9202ab740b933b1b1a4160d28884`
and `sha256:861109501890a445c89eb23eddb02762f16f49022dceeb0a0726022899c88888`.
Sanitized reports and assessments are in ignored `artifacts/container-security/`
under `secure-api-scan`, `secure-executor-scan`, `secure-web-scan` and
`secure-web-arm64-scan`; the unchanged proxy reports are `proxy-final-sanitized`
and `proxy-arm64-sanitized`. Archives may be removed after retaining their hash
receipts; local images and sanitized evidence remain available.

Verification passed: immutable Yarn install/cache, dependency audit (no advisory
exceptions; 38 Moderate/10 Low still reported), the full structural/style lane,
real middleware traversal and cache-policy regressions, runtime-staging tests,
and both final images' UID-10001 esbuild/converter/offline-install checks. The
existing candidate-image smoke passed real authentication, routing, metrics,
executor and workflow execution against disposable local Compose storage. Its
containers/network/volumes were removed. Headless `studio-server:ui:observe
dashboard-save-button.spec.ts` passed against the actual production web assets,
including editing/saving and Evaluations without a false conflict notice, using
mocked API data. Its exact test container was removed too. The existing eight
POSIX-only release-helper tests remain skipped on Windows; no new critical
security/runtime test uses a platform skip.

Follow-up review tightened report validation: every result must carry an actual
package array with named entries, valid OS versions and valid supplied language
versions; Go main modules may legitimately omit their version. Vulnerability IDs,
package names and installed versions must be strings, not merely truthy values.
Malformed inventories previously passed the nonempty-length check. Lean regression
matrices now reject them while preserving all six real platform reports. Cleanup
regressions cover nested fixture-free parents, exported browser/bin/type targets,
unexpected files, and real directory symlinks/junctions without platform skips.
The complete structural/style lane and real non-root Linux packaging test passed.
Rebuilding API with these rules reproduced the same final image ID above; the
current runtime payload therefore did not change. The stricter validator accepted
all six existing real reports. Fresh CLI controls also accepted the patched local
proxy and rejected the immutable upstream base over the remote-registry path on
its known Brotli finding; that negative control is not the final Rivet proxy.
Review evidence is retained under `artifacts/container-security/review-*`.
The headless production-assets save/Evaluations browser check also passed again,
and its exact temporary container was removed.

### Current qualification after boundary review — 2026-10-25

The linked-root regression reproduced deletion through a supplied root junction
before the fix; it now rejects that root and preserves the linked source tree.
It passed on Windows and inside the non-root Linux image, without platform skips.
An ARM64 runtime also reproduced the former CLI mismatch (ELF machine 62/x64,
where 183/ARM64 was required). The corrected cross-build artifact has machine
183 and executes esbuild 0.25.12 successfully in that ARM64 runtime. Unsupported
target architectures are rejected before toolchain downloads or writes. This is
artifact/CLI verification, not full ARM64 API/executor or GKE qualification.

Both AMD64 final images passed the stronger UID-10001 CLI architecture/version,
JavaScript transform/plugin, converter and offline-install probes. Fresh scans
still report **zero High/Critical and 67 total findings each**, with no exemptions:

- API: `sha256:ee1119456a979742617bd3d575a250bca0d5820ec9f57a70cbe850d1019e0565`.
- Executor: `sha256:a6030f0bc9f7b8dac63739ff56193a8071f685ad3247671ebe96e4d07e842892`.

The complete structural/style lane, repository checks, candidate-image application
smoke and headless production-assets browser check passed. The application smoke
used only disposable local data and removed its exact Compose resources. Reports
and logs are under ignored `artifacts/container-security/adjacent-*`; web/proxy
payloads and their existing scan results did not change. No release architecture
was added and no production resource was accessed.

These are local image/functional results, not GKE qualification. Committing this
source change does not deploy, change cloud resources or publish images. Follow
normal CI and release approval separately before changing a running installation.

## Temporary qualification actor boundary

The November 6 tooling publication exposed two High findings for the same
[CVE-2026-78661](https://pkg.go.dev/vuln/GO-2026-6860), one in Helm and one in
kubectl. The earlier scan classified it as Unknown; rescanning the previously
published immutable actor reproduced the High classification without rebuilding
it. Both locked CLI graphs now require `golang.org/x/net v0.62.0` and its
compatible transitive dependencies. Helm 3.22.1, kubectl 1.36.6 and the pinned
Go compiler remain unchanged. No vulnerability exclusion or application-image
rebuild is needed for this tooling-only repair. Normal builds use readonly
module graphs; inspect real build inventories and run the existing non-root
CLI/TLS/HTTP2 fixture before the full actor scan.

The repaired linux/amd64 binaries passed that fixture locally. A rootfs binary
scan using the same November 6 database detected both Go inventories, confirmed
the fixed module in each, and reported zero High/Critical findings. A filesystem
scan with no detected inventory is not evidence of a pass. This local binary
check does not replace the final complete-actor image scan or GKE qualification.

Scan failures print the validated package/advisory/version records as JSON.
Qualification publication also preserves available sanitized failing assessments
in a separate `qualification-image-publication-failure-*` artifact. Raw scanner
reports, image environment/history and credentials are not uploaded. Successful
publication still requires its normal receipt artifact; failure evidence cannot
substitute for a successful publication or authorize deployment.

The persistent cleanup worker has its own small image under
`deploy/studio-server/images/janitor/`. Only pinned Node, system CA certificates
and `ws` 8.21.0 (matching `yarn.lock`) enter the final image; package managers and
the browser/deployment toolchain do not. The existing publication job separately
checks its archive identity, scans it with the same blocking policy and publishes
`janitor` evidence in `publication.json`. Its offline final-image probe imports
the real bundled janitor and performs an idle pass as UID 10001 on a read-only
filesystem. Cleanup authority, grants and ConfigMap/driver-digest binding are
unchanged. Runtime cleanup regressions remain in the reusable-staging tests.
The shared runtime-probe wrapper independently limits Docker execution to 30
seconds and removes its uniquely named disposable container even if the test
program's event loop is blocked. Probe failure and unconfirmed container removal
both prevent publication; no application or Kubernetes resource is removed.

The API image bundles the actual autoscaler entrypoint and its runtime-only
dependencies instead of copying selected source filenames. Build Images boots
that packaged command before candidate Compose traffic. It eagerly resolves `ws`
and requires the child's own port-bind acknowledgement as well as health, with
negative regressions for an unloadable package and an occupied health port.
Clean-source admission precedes both qualification/cleanup image builds, and
their archives share one scan/identity verification path. Neither this local smoke
nor a successful image scan substitutes for GKE rollout qualification.

The qualification actor is a separate final-image security boundary, not covered
by passing API/executor scans. Its Dockerfile must use the same pinned Node and
Go/esbuild remediation as the graph-capable images. It retains esbuild 0.25.12's
JavaScript API and all six platform packages, replacing their binaries with the
existing Go 1.27.4 build. Both executable resolution paths are tested. npm stays
available, with npm 11.21.1, its dependency-only Undici 6.29.1 update and the
existing cache-policy source/behavior guard. The final UID-10001 image runs the
same transform/plugin, converter and offline npm installation checks.

The actor's Helm 3 and kubectl 1.34 patch-line updates must also pass the complete
image scan and real chart/transport checks; updating a version is not itself
security evidence. Do not switch Helm majors or use an incompatible kubectl
minor merely to reduce findings. Kubernetes documents the supported
[kubectl version skew](https://kubernetes.io/releases/version-skew-policy/#kubectl).
Helm 3.22.1 is rebuilt from its checksum-verified upstream module using the pinned
Go 1.27.4 compiler and a locked build-only dependency policy (`-mod=readonly`).
Building the actual upstream command as a dependency preserves its real
main-module version/checksum in Go's build inventory; a `(devel)` main module is
rejected, not relabeled or ignored.
This preserves future advisory matching in addition to fixing today's findings.
The official binary still uses Go 1.26.9. The local build identifies itself with
`+rivet.go1.27.4`, not a fabricated upstream Git commit; its build inventory and
license are retained under `/opt/rivet/toolchain`. The official kubectl 1.34.13
binary still contains vulnerable x/net and x/text versions. A small locked
build-only Go tool module compiles its **unmodified upstream main package** with
matching Kubernetes 0.34.13 libraries, x/net 0.60.0 and x/text 0.42.0. The retained
tooling/test-only compression dependency resolves to patched 1.18.7 source too.
No local replacement main or Kubernetes source fork is maintained. Normal image
builds cannot rewrite this policy or its checksums. Both CLIs retain actual
upstream module versions/checksums and explicit Rivet rebuild markers; no Go
compiler or build cache enters the final actor.

The additional mandatory non-root final-image probe runs real kubectl against a
temporary local trusted-TLS/HTTP2 API, with an explicit synthetic kubeconfig.
It checks file-backed exact-identity writes, a committed write with a lost
acknowledgement (no resend), read-only inspection and rejection of a stale
resource version. It cannot access a host kubeconfig or live cluster. The
separate actor browser/video and chart-render checks remain required.
The named `qualification-toolchain` build stage runs that probe before copying
or compiling the application checkout. Independent tool layers do not depend on
`SOURCE_SHA`; full actor builds still include all source, dependency and browser
gates. Testing this stage alone is not a passing full-actor vulnerability scan.

The maintained actor source projection excludes **only**
`packages/app/src-tauri`, the unused native desktop backend, using Git's explicit
sparse-checkout mechanism. The browser editor and hosted source remain present;
no native desktop binary is built or installed in this image. This is removal of
an unused component from the actor package, not an advisory exception or scanner
path exclusion. Desktop source files, Cargo manifests/lockfile and their separate
audit in the real repository are unchanged. This does not remediate or qualify
the desktop ZIP dependency itself. Its
[upstream advisory](https://github.com/zip-rs/zip2/security/advisories/GHSA-m665-v7pm-7grj)
remains relevant to desktop maintenance.

The full commit/tree identity is retained. Shared source admission validates the
original SHA, exact allowed projection, exact excluded paths and absence of the
excluded working-tree directory. Unexpected sparse paths, assume-unchanged flags,
hidden required files, dirty content and foreign revisions fail closed. Full
clean checkouts remain supported; they cannot use arbitrary skip-worktree flags.
The installer, offline actor and provider entry point all use this boundary.
The context builder uses that same verifier before cloning and after applying
the permitted projection. Admission explicitly includes all non-ignored
untracked files, regardless of `status.showUntrackedFiles`, and disables Git's
configured filesystem-monitor hooks. A user's display/performance preference is
not source-integrity evidence and must not execute a host hook during inspection.
All verification and context-building Git commands disable replacement objects:
an expected `HEAD` SHA must refer to its actual committed tree, not a local
`refs/replace` substitution. A replacement cannot make unrelated bytes qualify
as the expected source. Existing host replacement refs are left untouched.
Regression tests check original native bytes remain unchanged, along with hidden
edits/missing required files and projection changes. No container scan finding is
ignored, reclassified, or waived by the desktop's separate audit policy.

### Qualification actor scan — 2026-10-30

Release preparation later observed production on GKE 1.36.4. The current actor
therefore deliberately advances kubectl to upstream 1.36.6 and its matching
0.36.6 libraries, retaining the pinned Go compiler and reviewed networking/text
minimums. The previous 1.34 client is outside the supported one-minor client skew.
This client update requires a fresh build, transport probe and full actor scan;
the historical image/scan below does not qualify it. See the upstream
[version-skew policy](https://kubernetes.io/releases/version-skew-policy/).

The final local Linux-amd64 actor
`sha256:9dedcb136e4dd71cda5a519162a563474008c59cac331f6f50441c1895783b25`
passed the unchanged Trivy gate with **zero High/Critical** findings, compared
with 247 in the initial actor. It retains 56 Medium, 11 Low and 10 Unknown
finding instances. They remain in the report; no exception or suppression was
added. The analysis used database `UpdatedAt=2026-10-30T01:01:11.134360213Z` and
was recorded at `2026-10-30T10:37:38.284Z`. The sanitized assessment binds its
image ID, platform and archive hash. Reports are under
`artifacts/staging-security-20261030/acceptance/actor-scan`.

This is a disposable clean-source local build, not a published release. The
separate actor preflight, real frontend Playwright journey and CLI/TLS/HTTP2
probe passed. The exact scanned image also passed 78 Linux transport/chart,
two source/installer and 27 kernel-lock/process tests, with no skips; their
fixtures use synthetic local data. Preserve normal CI,
published-source binding and provider qualification before cloud admission.

### Source-admission review follow-up — 2026-10-30

The subsequent review reproduced a clean-source bypass when
`status.showUntrackedFiles=no` hid an extra source file. It also verified that a
configured Git filesystem-monitor hook could execute during the earlier source
inspection. The shared verifier now explicitly includes untracked files and
disables that hook. The builder uses it on both sides of cloning instead of
maintaining separate, weaker clean-checkout assertions.

The strengthened existing source/installer regressions passed on Windows and
Linux, including real configured-hook and hidden-file cases. Linux used the
previously scanned image with only the three reviewed source/test files mounted
read-only; this is current-source test evidence, not a new immutable-image scan.
The earlier image/scan identities above remain historical, unchanged evidence.
Rebuild and scan the exact published candidate through normal CI before using
the updated actor. No dependency versions, scanner rules or native desktop
sources changed in this follow-up.

Further source-identity review reproduced a local `refs/replace` substitution:
`HEAD` still reported the expected SHA and ordinary Git status was clean, but
the working tree contained different source. Verification and context-building
commands now use `--no-replace-objects`. The existing regression checks both
direct verification and rejection before cloning; after removing the fixture's
replacement, ordinary verification succeeds again. Both source/installer tests
passed on Windows and Linux without skips, along with the seven security-policy
regressions. Linux again used reviewed read-only overlays, not a newly built or
scanned actor. No real repository replacement refs were changed.
