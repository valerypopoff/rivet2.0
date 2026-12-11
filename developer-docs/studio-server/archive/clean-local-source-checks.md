# Clean local source checks

## Managed command ownership

The shared `runManagedGateCommand` runner always owns its process tree. Output
inheritance, capture, byte limits and log observers do not select process lifetime.
Linux/macOS use the existing owned process group; Windows uses the existing
kernel job from creation. Successful completion still requires child closure,
the required ownership proof and the original deadline. Missing groups keep the
existing cheap kernel-confirmed exit path. No new process supervisor is added.

The old `settleTree:true` spelling remains accepted for callers in pinned
qualified code; disabling ownership or supplying non-boolean behavior flags
fails before launch. Current callers need no opt-in flag. The separately
journaled `retainOnFailure` case remains a failure with an intentionally retained
observer. It applies only to an ordinary, timely nonzero exit. Cancellation,
output overflow, failed output observers, native command errors, signal exits
and expired deadlines cannot use that exception to bypass process-group cleanup.
Container/resource ownership and independent absence checks are unchanged.

Regressions cover all output modes with confirmed/unconfirmed tree closure,
invalid policy flags, immutable cancellation and retained observers. Four
negative controls reproduce the previously skipped cleanup for a failed output
observer, native error, signal exit and late failure. Native Windows and Linux
tests exercise descendants that close or inherit their pipes, including an
output observer failure while a child ignores termination.
The real PostgreSQL/MinIO lifecycle remains a required downstream local gate.

The four packaged-provider journeys retain their 30-second preparation and
45-second test deadlines and run in Linux, matching the shipped actor. The
required `--native-provider` entry point rejects other hosts before running any
tests; direct test-file runs skip those four journeys outside Linux. This does
not skip the required clean local Linux profile or Linux CI gate. Native Windows
command/job, cancellation, retained-observer and fixture-removal tests still run
on Windows. Repeating the full Linux journey through a PowerShell job launch for
each kubectl command exceeded the test budget without exposing an actor defect.

## Local source and process coverage

December 10 coverage repair: the local process profile now runs the complete
Core suite after its fresh build when the source range changes Core, shared
compiler/Yarn inputs or the Core command contract. The existing required-stage
manifest and final result reject omitted, failed or skipped Core evidence.
The existing process runner owns the check declarations and Core selection.
`local-test-checks.mjs` provides one execution and result validator for optional
Core, worker scheduling, source storage and compiled storage. Both execution and
parent admission use these same declarations and validator.
The expected files come from the selected Git tree; a small native Node reporter
records completed files and the final test totals. Validation requires that exact
file set, all tests passed, and matching check ID, source, run, command, workspace,
config, platform and runtime. Test titles and console messages do not establish coverage. Filtered,
partial, stale or malformed reports cannot supply a pass. The TAP log remains
available for diagnosis. An existing report path, including a dangling link,
blocks execution before a command starts. Repeated isolation options are all
checked; an earlier valid option cannot mask a later conflicting option. The
child environment uses the same Core runtime pin as result validation. Failure
and cleanup handling remain with the existing runner.
The native regressions also exercise exit zero from test bodies and after hooks,
late asynchronous failures, and test definitions imported from helper modules.
Passing totals and exit zero cannot replace the expected completed-file set.
The existing process result stores these records once in `nodeChecks`. Admission
requires exactly the declared checks; duplicate, swapped or missing records fail.
Each record includes its elapsed time. Source and compiled storage still share
one 300-second phase deadline, and cancellation or expiry prevents the next
command from starting. Completed records remain available if a later check fails;
a failing command cannot be accepted because it left a successful-looking file.

The worker and storage migration removes their console-summary and test-title
parsers. It preserves the 13 source files, two compiled files, actual package
commands, API automatic configuration and plain Node compiled invocation. Core's
explicit compiler override is reset for the API checks. The fixture-startup,
retained-data, pilot and writer-settlement domain validators remain unchanged,
as do source admission, cleanup and no-replay safeguards. The new helper is part
of the isolated tool context and recipe hash; its changes require Core coverage.
This follows Node's separate
[per-file and cumulative summary contract](https://nodejs.org/download/release/v24.22.1/docs/api/test.html#event-testsummary).
The workflow hashes, runtime pins, deadlines and conditional Core
selection are unchanged.
The local Core stage uses the existing `test:files` alias with the full glob
after its reporter options. Appending options after the `test` script's existing
glob can silently omit the report even when tests pass; the real-workspace
command regression protects that boundary.
The source/profile remains on Node 24; hosted Core CI remains on Node 22.
A root-level `yarn exec tsx` pass is not equivalent to Core's workspace test
command. Use `yarn workspace @valerypopoff/rivet2-core run test:files` for a
focused check, or `yarn test:core` for the full suite. All Core scripts explicitly
select its config. Full/shard globs are quoted so Windows does not expand a
command beyond its shell limit. See the governing
[Core import and local-command repair plan](ci-scheduler-isolation-plan.md#december-10-core-import-and-local-command-repair-plan)
for the implementation and local validation. The full Core suite passed 2,273
tests under Windows Node 22.22.3, with no failures or skips. After the definition
refactor, the actual local command and native validator also passed all 2,273
tests across 202 files on Windows Node 24.22.3 in 127.858 seconds. The new Linux stage
has selection/transport/result regressions but has not yet run in a committed-
source profile. That complete profile and hosted CI remain required before
delivery. Existing
successful receipts retain their original scope; they do not certify the
later `c97ebad8b` application merge or these uncommitted repairs.

The subsequent worker/storage extraction passed the actual Linux commands on
the working tree: 2,275 Core tests across 202 files, 16 worker tests, 131 source
storage tests and 18 compiled storage tests, all without skips. The two storage
commands consumed 58.415 seconds of their shared allowance; package builds plus
all four checks took 6m03s. This diagnostic run used the pinned Node 24.22.1 tool
environment and verified final source fingerprints and container removal. It
does not replace the complete committed-source profile or establish its total
duration. See the [implementation and remaining gates](ci-scheduler-isolation-plan.md#worker-and-storage-check-refactor).

Final-source validation found and corrected a test setup dependency: the early
API command regression had invoked the full worker file before Node's compiled
workspace exports existed. It now uses an owned TypeScript fixture through the
real API alias. A missing explicit configuration must fail; the normal automatic
API invocation must compile the owned fixture without an override. The
complete worker file remains required in the existing post-build process phase.
This keeps the source test independent of generated application output.

The separate Windows acknowledged-cleanup regression repeated its 12-second
wrapper timeout during final validation. Its six synthetic cleanup operations
each launched the same harmless native process, repeatedly paying Windows job
startup costs. The fixture now checks every operation's signal, budget and
ownership effects but uses one real native launcher per scenario. An explicit
execution count prevents accidentally replacing that boundary with all mocks.
The held-command timeout case remains real. The 10-second cleanup allowance,
12-second wrapper, 15-second test and production code are unchanged.

## Shared editor browser inventory

The ordinary hosted browser matrix and local browser-shard adapter both consume
scripts/ci/editor-test-shards.mjs. Decision AI model/menu coverage
(jev-nodes.spec.ts) and credential/pricing coverage
(llm-credential-names.spec.ts) now belong to that inventory. They use the existing
scheduler, preview server, artifact and report validation paths; there is no
separate maintained extra-spec list or new browser runner. The inventory guard
checks these regressions remain included, each declared file appears exactly
once across shards, and the existing balance/headroom constraints hold. A fixed
inventory count does not establish coverage and is no longer asserted.

Local validation still selects explicit complete shards. Adding files can change
shard assignments: select the applicable shards for the final source and record
which files actually ran. A single arbitrary shard does not certify all browser
files. The complete repaired files passed 36 cases locally in 149026 ms,
including setup, with no failures/skips/retries. Their test-case work was 96.3s
and 42.5s; the scheduler retains 180s/90s hints with margin. This worktree review
used the unchanged e8a373e27 application build and exact repaired test bytes,
then restored the owned build checkout. It does not qualify the final committed
source or establish hosted timing. Current assignments are llm-credential-names
in 1/7 and jev-nodes in 4/7; recompute them if the inventory changes. Existing
deadlines, single-worker isolated managed suite and no-skip/no-retry report
requirements remain unchanged.

The retained timing fixture is independent budget evidence, not another source
of test selection. Every declared browser file needs a measured row. Its existing
per-row local measurement format records newer local evidence separately from
the historical hosted observations; never label local timings as hosted results.
When inventory or scheduling hints change, run both editor-test-shards.test.mjs
and ci-performance.test.mjs. Estimated balance alone does not check measured
inventory coverage or measured headroom. Missing data must keep failing.

## One checkout for validation and audits

Use plain Node 24 to validate a committed revision without depending on the
ordinary working tree after bootstrap:

```powershell
node scripts/ci/validate-commit.mjs --sha FULL_SOURCE_SHA --base FULL_BASE_SHA
```

The launcher uses only Node built-ins and local Git until it creates a fresh
detached worktree under the user's `.codex/worktrees` directory. It then imports
the runner from that exact commit. The commit must contain the launcher; there
is no fallback to tools from another checkout. `--repository PATH` selects the
source repository, and `--worktree-root PATH` selects an explicit worktree root.
Use `--browser-shard N/7` when the existing pre-push selector requires it, and
`--context NAME` to select the existing local Docker context. Do not launch via
Yarn, ambient Node preloads or `NODE_PATH`: their loader or module search path
can belong to another checkout.
Bootstrap and identity checks use the same explicit Git line-ending settings
as the existing clean profile, with global/system Git configuration disabled.
An ambient `core.autocrlf` must not make different stages disagree about the
same checkout's cleanliness.
Checkout creation explicitly disables sparse checkout for that command, so a
sparse ordinary checkout still produces a complete validation worktree without
changing the ordinary checkout's settings.

The fixed sequence is the existing pre-push profile, an immutable skip-build
installation for the isolated audit environment, `security:audit`, and the
current Rust audit/exception policy plus the configured no-fetch audit. The
profile retains its existing deadlines, parallelism, fixture ownership and
cleanup. The launcher checks the detached commit, tree and clean tracked state
before and after each stage. Results and command logs live under that worktree's
`artifacts/local-ci`; the selected SHA and tree are recorded in `summary.json`.
Each audit command streams its combined output into its `.log` file while it
runs, preserving diagnostics on cancellation, timeout or process failure.
The Rust validator receives the separate `rust-audit.json` stdout artifact;
the existing policy remains the single authority for parsing that report.
Failure to persist the summary fails validation. If a command already failed,
that original failure remains primary and the persistence error is reported
separately. Signal handlers are released even when saving the final summary fails.
The inner source, process and browser runners share `saveFinalResult` for this
terminal write: it records a separate persistence error and returns a failed
outcome while preserving the original failure. Progress writes still stop work
immediately if they fail. Failed phases leave their final write to the caller,
so a completion write in `finally` cannot mask the phase error. The launcher
surfaces the profile's failure message.
Failure text retains nested and simultaneous causes without serializing arbitrary
error properties. A failed container's detailed result is attributed only when
its source commit and tree match; transport and cleanup errors remain visible.
Cleanup supplies the primary failure only when no earlier failure exists.
The inner-profile regressions in `scripts/ci/rehearse-source-contracts.test.mjs`
cover simultaneous command/evidence failure, fatal progress writes, missing final
evidence, nested causes, source-bound child errors and the real pre-Docker
preparation/cleanup path. They add no Docker campaign, retry or timeout increase.

The local browser adapter selects an available loopback preview port immediately
before launching Playwright and passes the existing `PLAYWRIGHT_CI_PORT` override.
It records that port in its result. Playwright retains `strictPort` and
`reuseExistingServer: false`: a later bind race fails instead of using another
server. This does not change hosted CI's default port or the pinned browser
transport. The real-listener regression verifies that an occupied listener is
neither selected nor closed.

An ordinary branch switch cannot change the runner, late imports, lockfiles or
audits. A changed validation checkout, mismatched profile receipt or failed step
stops further work. The launcher never pushes, dispatches CI, recovers staging
or deploys. Promotion continues through the existing exact-SHA workflow after
all required results pass; this local summary is not release authorization.

The worktree is retained on both success and failure. Archive its results and
remove only that worktree with normal Git tooling after review; no global prune
or forced checkout cleanup is part of this launcher. The focused regressions
are `scripts/ci/validate-commit.test.mjs`, registered in the source suite. Their
Git fixtures cover branch switches before late imports, dirty/changed source,
wrong receipts, failed stages, sparse/CRLF configuration, summary-write failures
and ambient loader rejection without Docker, registry calls or cloud credentials.
The CRLF regression compares a text-data fixture; bundled launcher code is
executed as fixture input rather than inspected for implementation text.

December 9 source-acquisition simplification: develop Verify Studio Server
[`48357423913`](https://github.com/valerypopoff/rivet2.0/actions/runs/48357423913)
failed before tests on `0d88959d1`. Its initial blobless fetch succeeded, but
checkout's deferred content download hit the existing 30-second low-speed guard.
The pinned checkout action retries explicit fetches, not checkout. The exact
remote cause of the stalled transfer is unknown; the same source job succeeded
in Build. This is separate from the application and cleanup repairs below.

The source job now uses an ordinary complete-tree, depth-one checkout. Removing
both the blob filter and sparse settings puts content acquisition in the action's
built-in retried fetch. The 30-second transfer guard, five-minute checkout limit,
eight-minute job limit, credential cleanup and verification commands remain.
The local adapter uses the same complete shallow tree, without an exclusion list
or sparse-checkout setup. Policy regressions reject deferred-content settings and
source-ref overrides; the real-Git fixture covers source metadata, dependency
archives, a previously excluded desktop sidecar, exact identity and isolation
from dirty host files. Local checks do not simulate GitHub network availability.
The focused policy/adapter suites passed 75 tests, with the two existing opt-in
Docker cases skipped. Both new regression boundaries failed before the repair.
Formatting and workflow lint passed. Before CI, validate the final local commit
with the required pre-push profile against full base
`0d88959d147562e7baecac69e3863b0ccd830f9a`, selecting browser shard `7/7` because
the shared host adapter changed. Keep the generated SHA-bound summary as the
validation receipt; these focused results alone are not that gate.

December 9 validation follow-up: the shared repository policy and its 19
regressions, API TypeScript check, 13 compiler controls and complete root
`test:style` passed locally. The focused API suite passed 54 cases. The native
selection passed 118 cases, failed one authored fractional-clock input and
skipped two platform/optional cases; after correcting the input to use the actual
deadline addition, all 18 settlement controls passed. The skips do not replace
required Linux/Docker coverage. Evidence: `artifacts/local-validation-8f5a7fb8`.
Final committed-source and packaged-image validation remain pending.

The first clean profile on `260341d87` passed source/native, all 131 Linux
lifecycle cases, 18 compiled readiness/cleanup cases and real writer/retained
data checks. Its browser shard exposed two failures during common fixture setup:
the helper tried expanding the unused global server-actions menu before the
bundle scenarios began. The bundle fixture now uses the helper's existing
`expandActions: false` option. This preserves the actual bundle-menu assertions
and action deadlines; focused browser proof and a new final-SHA gate are required.
Both affected cases subsequently passed in the focused Playwright run (30.2s),
with owned browser cleanup. The original shard finished 73 passed / 2 failed;
that failed profile remains failed. The correction changes fixture setup only,
and requires a new immutable-source profile before CI.

The actor's independent packaged test manifest now also requires the settlement
suite and checks for its output witness. The source/housekeeping manifest alone
was insufficient. This packaging-registration delta changes no application or
browser files; it needs the final-SHA pre-push profile and a fresh actor build/scan.
After the full browser profile on `d41d31b50` passes, an incremental pre-push range
may use that validated ancestor as base, retaining its browser evidence and
requiring all source/native/process/real-store stages for the final SHA. Verify
the application/browser trees are unchanged across that incremental range.

The stricter policy now distinguishes annotated test-fixture code copied as
bundle input from implementation text. Existing data-only helpers document their
project/manifest/certificate reads; benchmark provenance fingerprints the compiled
Core artifact. Four exact type-only dependencies between API test adapters and
the shared deployment readiness/settlement contracts were reviewed in the import
boundary registry. No source-reading migration allowance was added.

Run the existing source/native CI job against a committed revision, with a
fresh Linux checkout and installation. This is local diagnostic evidence;
GitHub checks and release qualification still run independently.

The December 9 Build failure on b3c6cc05a exposed a missing repository-wide policy
gate: the source profile ran the Studio Server suite guard but omitted the root
source-reading guard. The correction is implemented and **not yet validated**.
Root `test:style` and local/CI source verification now invoke
`scripts/ci/verify-repository-policy.mjs` with the same fail-closed list of cheap
repository checks. Registration checks reject a missing, substituted, duplicated
or failure-masked invocation, and reject root-only copies of those checks.
The root call must run first, without shell operators that can skip or mask it.
Regressions independently retain the complete required list. The existing owned
runner bounds policy commands and confirms child-process settlement.
This covers policy, file-tree/import boundaries, documentation links, source
architecture, workflow/entrypoint contracts, package versions and PnP state.

Compiler negative controls now use explicit, test-owned in-memory source/config
inputs rather than loading and editing implementation text. The positive test
still checks the actual readiness implementation, API adapter and declarations.
The compiler host isolates negative cases to that in-memory map and TypeScript's
standard library; missing imports cannot borrow actual repository files. Root test
policy parses actual code, recognizes read aliases and computed calls, follows
test-helper imports and does not let a fixture annotation authorize an explicit
implementation-file read. Existing indirect legacy readers keep a fixed consumer
boundary; the current repair adds no source-reading allowance for the new tests.
Neither fixture annotations nor direct legacy allowances inherit into helpers.

When validation is authorized, run the shared policy and its regressions first,
then the readiness type/regression gates. Also finish the **complete** root
`yarn test:style` invocation: the prior failed run stopped before its later checks.
Run that invocation before App/API runtime tests, with no overlapping consumers
of compiled Core output; its Graph Builder checks rebuild Core. Do not insert
the whole command into the build-free source lane or concurrent process/browser
lanes. Then validate the final committed SHA with the required pre-push profile
and applicable packaged gates. Earlier local receipts do not certify this revision.
The user requested implementation and a stop: no new checks, commit, push, CI run
or deployment accompanied this repair.

The additional failure in develop Verify Studio Server `48339164769` requires
the deadline/Linux cleanup follow-up as well; policy success alone is insufficient.
Integer synthetic clocks remove accidental fractional assumptions. Explicit
fractional and sub-millisecond regressions retain downward budget allocation,
late-reply rejection and no deletion after an uncertain ownership read.

Native command escalation and exit verification use separate budgets. The
100-ms cleanup kill delay does not limit process-group inspection; inspection
uses at most five seconds and never exceeds the original remaining command
allowance. Zero allowance cannot certify exit, and a delayed event-loop callback
cannot convert late evidence into success. Diagnostics carry only bounded timing,
fixed reason/code fields and the original cause, without process names or paths.
The storage helper captures them per command, including when the primary error
is a shared or immutable cancellation reason.

`command-tree-settlement.test.mjs` runs in the source and packaged suites.
`managed-history-cleanup-native.test.ts` executes actual Linux children and procfs
through the storage cleanup helper, covering a deliberately delayed inspection,
cancelled observation and unreadable proof without replay. It is required in the
Linux lifecycle source suite and the compiled API pass; their validators reject
missing or skipped witnesses. The existing real cold PostgreSQL/MinIO phase
still supplies actual Docker coverage. These additions are implemented but unrun.

The source review consolidates settlement allocation in one helper and accepts
only the kernel's exact owned-group `ESRCH` result as the fast absence path.
Denied signals and unreadable process tables still fail. Native regression
commands leave a real descendant for the group kill/inspection, rather than
accidentally testing only this fast path. Setup and cleanup consume one absolute
test allowance. Diagnostic callback exceptions retain precedence of the actual
command failure/cancellation; a callback failure also rejects an otherwise
successful command. These review changes have not been validated.

The adjacent audit also binds local source/browser/process commands to their
enclosing phase deadline through `runLocalCommand`. Its pre-dispatch and
post-completion checks complement cancellation: a late timer cannot admit a
late success. Log persistence and caller output observation run together.
The first command/output failure remains primary when a later child error arrives.

Direct maintenance adapter callers now enforce both execution and shutdown
deadlines by clock observation, retaining the original shutdown grace. Diagnostic
reads enforce their own allowance and the cleanup reserve after completion,
and publish only fixed error metadata and bounded settlement detail. The compiled
gate now requires the existing readiness witnesses as well as the three native
cleanup witnesses. Run the updated local-command, command-tree, maintenance,
diagnostics and registration regressions before the final profile. All these
adjacent repairs remain unvalidated.

The retained-reuse repair adds `retained-staging-reuse.test.mjs` and
`staging-bootstrap-origin.test.mjs` to source and packaged lifecycle coverage.
They exercise the shared next-owner contract, preserved failed receipts,
native-origin acknowledgement, lost recovery replies and independent guard
deletions. The existing `retained-data-provenance.integration.ts` also exercises
legacy recovery and the next owner against real PostgreSQL/MinIO, preserving
recording bytes. Select a browser shard with the pre-push profile to run that
existing managed-data lane; source-only tests do not replace it.
Its baseline capture is explicitly required so the original exception reaches
the test log. An optional `unavailable` result must not hide the failing boundary
behind a later outcome-comparison assertion.
The native fixture's Docker reads/publication/cleanup use the existing async
command runner. Blocking this same Node process also blocks its local Kubernetes
server: an expired keep-alive socket can fail the next metadata request with
`ECONNRESET`. A controlled stalled-event-loop diagnostic reproduces that fault;
the command regression requires a real control-plane HTTP response while a child
is waiting for an explicit release. Keep transport deadlines and no-write-retry
semantics unchanged.

The long retained-data fixture explicitly publishes fresh synthetic janitor
health before each owner admission, preserving the ConfigMap UID. Reads never
refresh it, and the stale-health negative still rejects admission. This models the control-plane observation; it
does not certify the real cloud janitor. Its result requires five verified
owners, the legacy `recoveryToNextOwner` witness and an
`acknowledgedRecoveryToNextOwner` witness. The latter preserves all 751 retained
recordings plus the failed attempt's recording, preserves the original origin,
resumes interrupted completion, rejects pending persistence and verifies the
next owner's actual fixture preparation. Both witnesses bind distinct failed/next
operation IDs. The log reader and final local gate share the same validator, so
an older four-owner result cannot stand in for this coverage.

The metadata-reader follow-up replaces the managed fixture's custom snapshot
assembly with the actual `readStagingDataProvenance` path. The test transport
supplies controlled Kubernetes identities and runs the exact backend/web commands
against the owned Linux fixture. It uses standard local Node module bundles for
pg/S3, with no alternative collector or loader hook. The live decoder requires a
valid prefix, table/object collections and an explicit nonnegative pending count;
missing ledger data cannot become zero. Pending observations remain readable,
while recovery admission requires zero. Historical snapshot bytes/hashes are
unchanged. The synthetic recovery fixture also returns the complete live shape;
its fault callbacks cannot silently default a missing field. Backend and web
live JSON parsing share the bounded, sanitized decoder, including publisher
acknowledgement. Regressions check the precise refusal and whether a command or
write was reached, rather than accepting any thrown error. The new regressions
and fixture changes passed the 109 focused tests and the real-store five-owner
journey, preserving 752 recordings. The final clean-commit profile is still
required; the earlier passing profile does not cover this follow-up. Include
both `staging-data-provenance.test.mjs` and `ci-retained-recovery.test.mjs` in the
next focused validation before the existing real-store and full-profile gates.

Storage readiness uses bounded PostgreSQL/MinIO observations under the existing
45-second storage-start and 30-second suite-start limits. It closes the actual
PostgreSQL client on cancellation, refuses success after the deadline, and does
not retry permanent authentication failures. CREATE/DROP are separate one-shot
fixture mutations: a lost reply is unknown, not permission to repeat the command
or continue the test. Only acknowledged creation permits SQL cleanup; otherwise
the enclosing owned container is the cleanup boundary. The writer's ten-second
CREATE timeout is unchanged.
The read-only probe also tolerates connection resets, early PostgreSQL EOF and
object-storage socket closure during startup, within those same deadlines. The
December 9 develop failure exposed a narrowed transient-error list: a Docker port
can accept and close a connection before the final PostgreSQL listener is ready.
Regression coverage uses the real pg driver against deterministic TCP EOF/reset
peers, plus query and HTTP socket failures. Authentication and unknown errors
still fail immediately. This policy applies only to SELECT 1 and the health GET;
it never retries migrations, seeds, CREATE/DROP or application requests.
The API and actor adapters now delegate to the same fixture-only
`fixtures/storage-readiness.mjs` implementation. The actor retains bounded DNS
propagation retries for its namespace Service; desktop probes do not acquire that
exception. The helper supplies the installed pg driver's stream factory, keeps
idle errors observed and cancellation armed through `end()`, and destroys only
its own stream on expiry. Admission still ends at the original deadline; a
separate one-second maximum joins transport cleanup. Cleanup failure remains an
error, with the original observation/cancellation failure preserved.

The managed suite claims one process-local owner before creating roots or
changing environment variables. Overlapping construction fails before mutation;
an old close/cancellation cannot restore its environment over a successor. The
owner permits the existing scoped per-test environment overrides; it does not
require each value to stay constant. A failed, unconfirmed cleanup retains the
owner until the existing isolated worker boundary terminates it.

The suite accepts caller cancellation before construction and carries it through
loading and initialization. It fences close synchronously and joins raw setup
and startup work, not the initialization promise whose catch joins rollback.
This avoids a circular wait. A pending import is joined, not treated as cancelled
merely because a waiting promise expired. No acquisition, seed, migration or
child startup may begin after cancellation is observed.
That join and writer disposal share a sixty-second cleanup deadline; owned
container cleanup receives the remaining deadline rather than starting another
sixty seconds. If startup or writers cannot settle, cleanup fails and retains
their roots/stores for the enclosing owner to recover. It does not delete under
potentially active work or claim that a timeout stopped the work.
Construction/import and storage-acquisition failures restore their own environment
and roots after settlement. The async-process helper likewise owns its root before
acquiring storage and passes the caller signal to storage and child startup.
Its cleanup requires an observed process exit: the existing ten-second
shutdown request and ten-second graceful wait are followed by at most one kill
and a one-second exit observation. A missing exit retains storage/root and
reports uncertainty. Stop, cleanup and restart are memoized; a released root
cannot start another process. Private fixture dependency seams permit
deterministic failure injection; they do not change application endpoints or
replay initialization.

Explicit async-fixture close or restart fences public commands and metadata
reads synchronously, before deferred teardown begins. The internal shutdown
request still uses the same memoized stop operation. Restart removes the
retired process's cancellation listener before transferring control; only the
replacement listens for cancellation. The regression requires one active
listener after handoff and none after final cleanup, and verifies that a stale
managed-suite close cannot change a successor's environment.

The short ownership/race regressions use the existing runtime-injection seam
with explicitly shaped lifecycle doubles; unexpected application operations
fail. They retain their five-second watchdogs and release held operations in
unconditional teardown. Cases that deliberately leave a cleanup owner unusable
live in separate test files, using the existing Node test-process isolation.
No reset method can turn unconfirmed cleanup into reusable state.

Actual application loading remains in the existing real consumer tests. Their
normal fixture logs now separate setup/runtime loading, initialization and
cleanup timing without exposing environment values. A cached or double-backed
test is not cold application evidence. This distinction fixes the December 9
regression design error: a five-second race test previously spent over eight
seconds loading the application before its cleanup operation even began.

History storage records each unique name, ownership label and resolved image
before Docker launch. A missing launch reply triggers bounded exact-name
inspection, never a second launch. A first empty result cannot prove cleanup;
unknown or foreign ownership remains a failure. Removal attempts are memoized,
and independent cleanup uses its own deadline after observation cancellation.
The enclosing owner label is validated before recording a launch intent. A
failed probe destroys its disposable socket without waiting out the admission
budget for graceful shutdown. Both adapter regressions observe the owned client
socket's close event; a deliberately half-open peer is not evidence that the
local socket survived.

The subsequent d535d40b3 clean profile passed source/native and compiled Linux
checks, but the Windows-host cold fixture failed in storage cleanup. Diagnosis
confirmed that its one-second unknown-launch visibility window also truncated
acknowledged-container inspection commands, including PowerShell/C# ownership
startup. The correction has **passed focused working-tree checks**; the final
clean profile and real cold-store acceptance remain pending. Each cleanup
command now uses the remaining original 60-second cleanup allowance, shortened
by any earlier caller deadline. Deadline checks before dispatch and after replies
reject late ownership, removal and absence evidence. Repeated close returns the
same result; it cannot replay removal or refresh an expired allowance. An earlier
deadline from a concurrent closer fences the pending reply and all later work;
it does not restart or detach an already-owned native command.

Only an unacknowledged launch needs visibility polling. Its one-second window
starts after the first completed missing observation and controls admission of
additional reads, without shortening an admitted native command. Persistent
absence or foreign identity remains a failure. The owned runner, Windows kernel
job, cancellation isolation and exact identity checks are unchanged. Failure
context retains the original cause and records safe role/operation/budget/elapsed
and cancellation information; envelope duration is not measured Docker latency.
Cancellation is attributed to the original observation when its exact reason is
retained, even if that reason is itself named `TimeoutError`.

The cold fixture's identity/log/release commands share its original 30-second
observation deadline; close and final absence checks share one 60-second cleanup
deadline. Neither extends the enclosing stage limit or retries the release
mutation. Diagnostic collection retains its five-second total allowance,
two-second reads and fifteen-second cleanup reserve.

`managed-fixture-lifecycle.test.ts` adds deterministic controls for decreasing
allocations, lost launch acknowledgements, late/expired replies, cancellation
isolation, failed-close memoization and safe failure context. The Windows-only
`Windows owned fixture cleanup:` cases in `scripts/ci/local-command.test.mjs`
run `managed-history-cleanup.windows.ts` through the real owned launcher, using
harmless Node children and synthetic storage replies. They cover acknowledged,
lost-acknowledgement, cancelled, expired and in-flight-timeout cleanup without
Docker or database access. The in-flight case requires the actual child to announce
readiness on stdout, then checks that native timeout preserves the failure and
does not replay the uncertain removal. These five cases retain their 15-second
test watchdog; the outer command has a 12-second allowance, short shutdown grace
and the test's cancellation signal. Run them on Windows with Node 24 and the
installed dependencies before
the final local profile; every case must execute, and a Linux pass provides no
Windows evidence. This process control does not replace the real cold-store
acceptance below. Checkout-local diagnosis remains at
artifacts/cold-cleanup-diagnosis-20261209-e3b19485.

Focused verification on Node 24.22.1/Windows passed API TypeScript, five readiness
type controls, 52 cleanup/readiness cases, 12 diagnostic cases and all five
Windows cases, with no failed, cancelled or skipped tests. The Windows selection
took 39.6 seconds. Evidence: artifacts/cleanup-focused-20261209-d2f6b28c/summary.json.
The initial bare-Node type invocation lacked Yarn dependency resolution; its
workspace-Yarn replacement passed without source changes. No clean profile,
compiled-runtime gate, CI, commit, push or deployment followed this focused run.

The lifecycle, cleanup-failure and unsettled-owner test files are registered with
the normal API suite and the local storage-lifecycle list. The local result reader
requires the critical cancellation/ownership cases as well as complete test
counts. The latter lane also executes the compiled readiness
test from its existing build. The host managed-data lane requires
`managed-fixture-startup.integration.ts`: one real PostgreSQL/MinIO fixture holds
initialization, observes an actual failed connection attempt, then releases the
barrier once and verifies readiness and cleanup. Its required
`managed-fixture-startup-v1` result is separate from the retained-data result;
neither a warm database nor an unrelated passing test count can replace it.
Before this stage launches storage, its parent persists the resolved image IDs
alongside the enclosing owner. Outer cleanup can therefore reconcile these
containers even when cold startup fails before the retained-data stage begins.
On Windows this is a host API with Linux storage, while the socket controls also
run in the Linux lane. The first focused run passed 65 checks, timed out one
mis-scoped cleanup test and skipped one optional Docker case. That result and
the later cold/warm diagnostic remain historical evidence. The subsequent
ownership/cancellation/isolation revision subsequently passed the focused
working-tree selection: 40 API cases, 12 actor cases and 25 diagnostics/contract
cases, with one explicitly excluded optional real-Docker case. The former timeout,
close, restart and pre-readiness cancellation cases also passed separately in
fresh processes. Evidence: artifacts/readiness-cleanup-focused-20261209-33c12822.
This remains source/tsx evidence. The subsequent remaining-validation run passed
formatting and test-style, then stopped at API TS2345 in
`managed-storage-readiness.test.ts:36`; it did not reach the final clean/compiled
profile, real cold-Docker proof or packaged actor/security gates. Evidence:
artifacts/remaining-local-validation-20261209-30979988. The subsequent typing repair
has now passed the focused gates recorded below; full final-source qualification
is pending and the current instruction stops before CI. Earlier source/tsx passes
do not certify this changed revision.
The compiled writer fixture records that one CREATE's outcome and elapsed time
on success or failure, alongside its existing process result and failure evidence.
Its readiness adapter accepts the installed driver's connection result without
depending on its value. Focused tsx tests transpile only; the fresh tsc build is
required to catch driver-interface type mismatches before process execution.

The readiness type contract now replaces `ClientConfig.stream` using `Omit`, then
requires the factory for the owned Socket. The optional custom client remains
optional, and the minimal client accepts pg's actual connect result. Both real-pg
regressions observe the Socket returned to the driver's factory invocation.
The API and protocol-peer URL imports have explicit module types; shared readiness
completion is `Promise<void>`. The health-GET callback requires its actual abort
signal and redirect policy; it accepts the normal fetch implementation without
making tests assume a nullable signal. The compile-only fixture uses type-only
imports and injected signatures, so its emitted module has no runtime dependency
on source-relative JavaScript paths.

`packages/studio-server-api/scripts/check-readiness-types.mjs` uses the installed
TypeScript and `tsconfig.readiness.json` to check the selected JavaScript bodies,
typed API adapter and compile-only positive/negative cases. It also requires the
actual implementation roots, enabled checking, typed exported signatures and
matching declarations. `verify-rollout-source.mjs` runs it before runtime work,
so local and GitHub source gates use the same entrypoint. The source suite includes
in-memory broken-producer, missing-fetch-signal, actor-mapping, peer, missing-export,
any-return, disabled-checking and missing-root regressions. Each injected type
fault must report its expected diagnostic at the changed expression; an unrelated
error elsewhere in the file is insufficient. Compiler `noCheck` and relaxed
null/any/function checking are rejected before program construction. These
configuration controls therefore do not repeat the full compile. Public compiler
APIs preserve the source file's parse settings when replacing text in memory.
The controls do not modify the checkout,
load the application or start storage. This supplements API tsc, compiled readiness
and the packaged actor gates; it does not replace any of them.

After validation is authorized, the narrow command is
`yarn workspace @valerypopoff/rivet-studio-server-api exec node scripts/check-readiness-types.mjs`.
Its regression command uses the same workspace with
`exec node --test scripts/readiness-types.test.mjs`. The focused December 9 run
passed both type checks and 33 tests: five compiler regressions, 15 API readiness,
12 selected actor readiness/read-deadline cases and one registration case, without
failures, cancellations or skips. All commands used Node 24.22.1. Evidence:
artifacts/readiness-typing-focused-20261209-4bf5baa7. This is source/working-tree
evidence only; clean/compiled, cold-Docker, packaged and CI gates remain pending.
The current instruction is to report and stop. Runtime deadlines, cleanup rules
and read-only retry scope stay unchanged. The active queue and coverage criteria are
in the checkout-local plan at
`artifacts/observer-evidence-repair-20261208/CURRENT-ROLLOUT-PLAN.md` when present.
That ignored evidence directory is absent from clean checkouts; it is a local
reference, not a shipped documentation dependency. The commands and required
gates in this tracked document remain available independently of that plan.

Failure diagnostics run only against exact owned fixture containers before their
removal. They retain operational PostgreSQL log lines, exit/OOM state and aggregate
wait metadata, never row contents or arbitrary SQL. Collection is capped at five
seconds and stops with at least fifteen seconds of its enclosing cleanup budget
remaining. A diagnostic error does not suppress the primary error or skip cleanup.
The native fixture and suite initialization also retain the primary exception
when teardown fails and print it before cleanup begins. Cleanup callers share
one promise, including its failure, so repeated teardown cannot resend uncertain
removals. A failed SQL or log diagnostic does not suppress the other observation;
SQL wait metadata is collected first. Diagnostic commands have their own small
output/termination bounds. Diagnostic data lives in the existing logs/result files.
Diagnostic failures retain fixed command-exit, deadline and process-tree reasons
without command stderr. A startup SQL diagnostic may itself be unavailable; that
does not establish a database defect or permission to skip the operational logs.
Readiness expiry also retains its last phase and error as context. The socket
regression observes final live connections rather than reusing an earlier close.

The December 9 fixture corrections require the focused source/API controls and
the final committed clean profile; a focused pass alone is insufficient.
The assembled tool-context import regression also guards new launcher imports:
the diagnostics module must be copied and hashed into the actual Linux wrapper,
not merely available in the developer checkout.
The historical CREATE timeout's underlying cause is not recoverable from its
saved failure alone, which lacked server diagnostics. Follow the bounded focused diagnosis
in the operational plan before the final profile. For this validation, run the
actor build/scan and complete profile without overlap, while keeping the profile's
existing independent-lane parallelism. This is diagnostic containment, not a
claim that resource pressure caused the timeout or a permanent CI policy change.

The current required gates and evidence ownership are described in
[CI integration and staging acceptance](ci-evidence-contracts.md). The clean
profile below remains mandatory. The actor build now runs its packaged lifecycle
and recovery regressions directly; scheduling changes select the focused
adapter fixture. NetworkPolicy acceptance belongs to the actual GKE dataplane.

When the actor or its bundled dependencies change, also run the existing local
actor command against the final commit:

```powershell
node deploy/studio-server/scripts/build-temporary-staging-actor.mjs <full-final-sha> rivet-local/qualification:<short-sha>
```

Its CLI now requires a fresh vulnerability-database scan of the exact built
image archive after packaged tests. It prints the retained assessment directory
and fails on any High/Critical finding. The source/image binding is recorded
beside the assessment; the temporary archive and private scan cache are removed.
The programmatic build function remains build-only because CI's publication
path already performs that same scan. Do not add a second CI scan or treat a
build/runtime-test pass as a security scan. These local records remain diagnostic
evidence, not a release certificate.

On Windows, archive scans use the checksum-pinned native Trivy 0.76.1 executable.
The CLI installs it into the ignored `.data/tools/trivy` cache when needed and
verifies its checksum on every use. Both backends share the same scan arguments,
ten-minute deadline and report assessment; Windows records native executable
provenance rather than claiming that the Linux scanner container ran. Linux CI
continues to use its pinned scanner container. Running that container across a
Windows-mounted multi-gigabyte archive timed out; the native negative control
found the same three SQLite findings in 7.5 seconds. Do not increase the deadline
or skip the scan to work around Docker Desktop filesystem overhead.

The source suite also exercises checkout lifetime with real Git in both the
develop and main timing modes. A local composite action's definition must remain
available through its post-job hooks. Keep the receipt validator's full checkout
for optional timing rather than replacing it with a sparse checkout. When this
shared verification workflow changes, the existing pre-push selector requires
an explicit browser shard; the aggregation-only repair uses `--browser-shard 7/7`.
Its whole-workflow recipe fingerprint was refreshed only after comparing every
work lane with the delivered source and confirming that only the aggregate
changed. Browser image, tests, setup and time limits remain identical; retain
the fingerprint guard when updating unrelated parts of that shared file.

Full Kind actor-preemption and retained lifecycle
journeys below are explicit diagnostics, not mandatory every-candidate gates.

For an explicitly selected controller/preemption diagnostic, build the actor from the committed SHA with
`deploy/studio-server/scripts/build-temporary-staging-actor.mjs`, pin its real
registry digest together with the janitor image and mounted runtime hash, and run:

```powershell
$env:CANDIDATE_RELEASE_MANIFEST = 'artifacts/application/candidate-release-manifest.json'
yarn node deploy/studio-server/scripts/verify-staging-actor-recovery.mjs --publication artifacts/qualification-image-publication/publication.json --output artifacts/actor-recovery-local --kind <pinned-kind> --kubectl <pinned-kubectl>
```

The output directory must be new and directly under `artifacts`. The fixture owns
a two-node Kind cluster, with a thirteen-minute work cap and separate two-minute
cleanup reserve inside the unchanged eighteen-minute CI job. Each recovery still
has the original durable ten-minute maximum and original operation cutoff.
It runs the actual actor Job and packaged Alpine janitor with factory RBAC,
preempts the original actor, proves detached-child retirement, reconciles a real
Helm install to idle or holds an active hook, and checks original PostgreSQL/MinIO
data. A loopback registry mirror may supply the same immutable image manifests
for local preparation; no Docker daemon configuration is changed. Local
protocol-0 publication/evidence is diagnostic and cannot authorize release.
External GCP routing/journal credentials are explicitly outside this local proof.
The controller fixture explicitly enables the same key sign-in as staging;
the ordinary compact fixture's open UI is incompatible with that contract.
The native Helm suite checks submitted values and the actual rendered API
environment before allocating a cluster. Synthetic fixture failures retain the
bounded native call/error in `janitor.log`, alongside the safe recovery hold.
The cleanup-only Helm command must suppress chart hooks, omit `--install` and
retain original release history. The source regression checks the actual shared
command arguments; native rendering confirms the migration hooks it suppresses.
Ordinary upgrades continue to run their normal hooks.
The first-bootstrap idle case must also pass: it has no preceding upgrade budget
to restore. Its source regression requires the original revision-one Helm intent,
matching values/manifest, bound store-native origin and a live normal owned PDB.
The existing guarded write binds that PDB's UID/version; partial guards, later
revisions, foreign evidence and uncertain writes remain blocked without replay.
Lost finish replies use the same original receipt validator in acquisition and
independent recovery. Require predecessor/candidate identity as appropriate,
typed writer exit and the unchanged recovery deadline. Reconciliation may close
an already completed handoff; it must not run cleanup again or create a new
automatic window. The transport-view regressions also retain the old hold's
evidence and reject a contradictory hold after a durable final receipt.
PostgreSQL dependency readiness must use TCP, not the initialization server's
Unix socket. The actor fixture waits through the actual authenticated SELECT
and MinIO-health path before its original data seed. A deterministic native
initialization-hold control reproduced the early-ready window and passed with
the new reader. Only read-only readiness observations may retry. The proof saves
its original error before cleanup and reports secondary cleanup/evidence errors
without replacing that cause; an unconfirmed cleanup cannot produce `proof.json`.
These historical controller/compact receipts retain their v3 meaning. New
canonical tooling validation uses the explicit component-integration-v4 contract;
neither a diagnostic nor source-only verification substitutes for the required
immutable pre-push profile below.

The readiness regression uses the real `pg` client against a black-hole TCP
listener: its own timeout is a plain `Error` without a code. Observe those
connection/SELECT deadlines within the same fifteen-second cap; authentication
errors remain immediate failures. Do not repeat a seed to recover readiness.
Kind cleanup similarly reconciles the original deletion inside its unchanged
two-minute reserve. Only exact owned exited nodes (PID zero, not paused or
restarting) may receive one non-force removal. Unknown replies are observed,
never redispatched; missing inspection or late absence cannot produce a pass.

The actor fixture must also acknowledge the production store disruption guards
before origin capture, seeding or Helm installation. Use the same protection
helper and verify both live PDB identities/status; store priority alone does not
supply that receipt. Missing protection blocks idle completion with an explicit
assertion. The source regression exercises the fixture preparation through the
Kubernetes HTTP transport before another expensive Job proof.

Recovery-fixture engine admission requires a local Linux engine, four CPUs and
15 GiB reported memory. GitHub's nominal 16-GB standard runner reports about
15.6 GiB; using the local profile's stricter 16-GiB floor rejected the actual
host before any recovery work. A regression uses observed hosted-runner facts,
keeps remote/Windows/undersized engines blocked and preserves the local profile's
default four-CPU/16-GiB requirement. `engine.json` records actual numeric
capacity before fixture allocation; no capacity or timeout is fabricated.

The source suite includes real shallow-checkout regressions for all four
application-reuse fetch consumers. They prove the older application tree is
initially unavailable, execute each workflow's exact SHA fetch against a local
Git origin, and verify compatibility without changing HEAD or fetching full
history. Workflow checks require authenticated application selection before
admission's bounded fetch and comparison afterward. The retained-pilot
checkouts' full-history setting is also protected. A clean workspace alone does
not model a depth-one CI checkout containing only the tooling commit.

## Run

For release/deployment changes, use the required pre-push profile:

```powershell
$sourceSha = git rev-parse HEAD
$baseSha = git rev-parse origin/main
node scripts/ci/rehearse-source-contracts.mjs --sha $sourceSha --pre-push --base $baseSha
```

This requires the source/native checks, a fresh Linux build and production
endpoint process pilot, its deterministic worker-scheduling regressions, and
the real PostgreSQL/MinIO retained-data lifecycle. The data test covers old/new
frontend assets, a legitimate settings revision, 751 retained recordings plus
one failed-attempt recording, normal cleanup and five successive owners,
including legacy and acknowledged-baseline recovery to next preparation. Required stages
cannot be skipped or replaced by
an empty successful command. That same required real-store stage checks that
the actual backend cannot finish its drain while an S3 write is held, and that
read-only inspection or an explicit later pass cannot restart its maintenance.
The result must contain `writerSettlementVerified: true`; a missing flag fails
admission. The focused development entry is
`yarn workspace @valerypopoff/rivet-studio-server-api exec tsx src/tests/writer-settlement.integration.ts`.
The report includes the compared base, changed
paths, declared stages, results and cleanup evidence.

After the fail-fast source/native gate, the independent compiled-process and
browser/managed-data checks run concurrently on engines with at least eight
CPUs and 18 GiB; smaller engines retain serial execution. They keep separate
checkouts, fixtures, reports and cleanup deadlines. A failed check still joins
the other check's bounded completion/cleanup before the shared source snapshot
can be removed. `summary.json` records `checkConcurrency`; no stage, selected
browser file, test worker limit or timeout is removed to obtain this overlap.

If the range changes UI/runtime dependencies or the browser runner, also pass
an explicit applicable `--browser-shard 1/7` through `7/7`. The command rejects
an omitted browser selection for those paths. Range inspection treats renames
as removal plus addition, so moving a UI file outside its package cannot hide
the UI change. Select all affected journeys in
review; a single shard does not establish coverage of every UI change. Run the
additional affected shards with the existing browser option when necessary.
The base must be a full, available ancestor commit; no fetch, push or deployment
is performed by the command.

The process pilot runs in the pinned Linux tool image with newly created
private PostgreSQL/MinIO services and no Docker socket or production credentials.
Its independent 20-minute budget covers setup, fresh install, build and tests.
It also starts the actual compiled API and checks its authenticated retirement
status, then observes a due deletion for a full maintenance interval to prove
that background work stays stopped. The process must exit cleanly on Linux.
This has a required result of its own and runs in API shard 1/4 in GitHub too;
mock retirement callbacks or a backend-only test cannot replace it.
Before the process fixtures, the same Linux runner now requires complete unit
files for managed operations, storage services, maintenance, process retirement,
workflow events and cancellation coordination. Its `storage-lifecycle` stage
rejects missing, failed or skipped coverage and records the selected files.
This includes the existing accepted-recording/evidence-owner ordering test that
caught develop `47837384608/1`, plus held-work cases for drain and disposal.
The process-only test had not covered that direct backend shutdown entry point.
The process fixture binds bootstrap cache and restore roots beneath its own
temporary directory, matching the non-root Linux runtime's writable boundary.
The shared process-result admission requires the writer stage in order; a
missing, failed or reordered phase cannot pass the final pre-push result.
The `api-writer-settlement-v2` result additionally requires
`eventCompletionVerified: true`. A test-only preload seeds the actual API's
event queue; the parent holds its completion INSERT with a PostgreSQL table
lock. The real retirement endpoint must stay draining while the write is held,
then return drained only after the result is persisted. No product test route
or replacement retirement callback supplies this proof.
The result also requires `cancellationCoordinatorJoined: true`: the preload
observes the actual API-owned coordinator join. Separate coordinator regressions
hold both request persistence and acknowledgement writes through retirement and
disposal. This preserves cancellation ownership without changing its outcomes.
The managed-data test runs in a fresh host checkout and uses the existing pinned
Linux asset publisher/reader; its test limit remains three minutes. When a
browser shard is selected, those host stages share its existing 35-minute limit.
All owned resources must be removed and observed absent before success.

The source-only command below remains useful for diagnosis. It does not satisfy
the release pre-push profile by itself.

Use plain Node on the host; no working Yarn installation or compiled workspace
is required to start the command. The validated host is Windows with Git and
Docker Desktop's local Linux engine. Allow Docker at least four CPUs and 16 GiB
of memory. The source-only profile accepts Node 22 or newer on the host;
pre-push and browser profiles require Node 24. The test container uses
the source job's pinned Node 24.22.1 on Ubuntu 26.04, Linux/amd64.

```powershell
$sourceSha = git rev-parse HEAD
node scripts/ci/rehearse-source-contracts.mjs --sha $sourceSha
```

The SHA must be a complete lowercase commit ID. The command checks that exact
commit, including when it predates the wrapper. Uncommitted edits, ignored
build output and the host installation are excluded. After editing code,
do not attribute an earlier committed-source pass to the new work.

For the bridge-network repair, also run the dedicated enforcing fixture against
the same reviewed source before delivery:

```powershell
node deploy/studio-server/scripts/verify-proxy-bridge-network.mjs --kind <pinned-kind> --kubectl <pinned-kubectl> --output artifacts/bridge-network-final
```

It creates only its own two-node Kind cluster, installs the pinned firewall-only
policy engine, verifies positive/negative connectivity and removes its exact
nodes. The output directory must be new. Both `passed` and `cleanup` must be true;
retain any failed attempt and check its actual resource disposition. Source hashes
are recorded in the result. This runtime fixture is deliberately outside the
fast source-only job. The same command is required by main's tooling-publication
workflow before its actor lifecycle can certify the new tooling.

Optional arguments are `--context` for another local Docker context and
`--output artifacts/local-ci/<new-name>`. Remote Docker endpoints are rejected.
All host fixture subprocesses inherit that validated context explicitly;
the user's default context and ambient `DOCKER_HOST` are not fixture targets.
An output directory must be new and directly inside `artifacts/local-ci`;
existing evidence is never overwritten. `--help` does not start Docker.

## Optional Playwright gate

To include one complete browser shard, run with Node 24 and select it explicitly:

```powershell
node scripts/ci/rehearse-source-contracts.mjs --sha $sourceSha --browser-shard 1/7
```

This first completes the source/native gate above, then creates a second fresh
checkout from the same snapshot on the local host. It installs immutable
dependencies, verifies tracked PnP files, builds Studio Server and runs the
selected shard through the existing `studio-server:ui:ci` entry point. No host
build output or `.env` file is copied into that checkout. Shards `1/7` through
`7/7` use the existing CI registry; the result records the selected files.
One shard is not a claim of whole-browser-suite coverage.

The source profile also runs the measured editor-work regression. It retains
the December 7 hosted timing evidence and checks every current shard against
the unchanged test budget with headroom, plus parity between the hosted
matrix and local selectors. This catches an unsafe allocation without needing
the local PC to run as slowly as a GitHub worker. Refresh timings when the
covered journeys grow; historical timings do not predict every future host.

Before building the app, the fresh host checkout now exercises the HA browser
dependency boundary. The negative control must fail specifically because
Core's CommonJS bundle is absent. The shared
`scripts/ci/ha-browser-runtime.mjs` command then builds only that target
and loads the actual probe dependencies. The same command runs before browser
and cluster allocation in HA CI. The pre-push result requires both observations;
a normal app build that happens to provide Core is insufficient. The expected
negative result is recorded in `ha-browser-cold-control.log`.

The required source suite also instantiates both real HA gate classes and
checks the pod reader consumed by final browser acceptance. Main
`47846872121` showed that loading browser dependencies alone could miss this
late adapter call. The common reader queries the current namespace and release
label on each call, rejects malformed/unavailable inventories, and retains the
owner UID/incarnation assertions. A missing reader fails before browser startup.
The same suite covers all concrete gate families, explicit verified browser
release inputs, setup failures after launch, and cleanup where one owner fails.
Certification must reject missing/mismatched release inputs before fixture work;
browser cleanup must attempt every owner and preserve the original failure.
The required source browser-contract suite also rejects a frontend inventory that arrives after the
observation deadline. Its Kubernetes reads share the same original abort signal;
child-command cleanup retains its existing allowance.

Node builds and real-service fixtures run on the host, where Docker is available.
Only Chromium runs in the same digest-pinned Linux Playwright image as CI, with
the fresh checkout mounted read-only. The source container still receives no
Docker socket or host home. This profile is a clean local build and browser
check, not a claim that the Windows host reproduces GitHub's Linux VM.

The browser stage has a 35-minute total limit: checkout at most five minutes,
installation three, build fifteen, browser preparation four, and tests twelve,
each capped by the remaining total. The source/native limits stay unchanged.
Ports 3100 (browser) and 5174 (preview) must be available; an occupied port fails
rather than stopping another service. The browser container is removed by its recorded ID and ownership
label. A failed or unconfirmed cleanup prevents success and retains the checkout.
For interrupted browser cleanup, use the separate `runId`, `containerId` and
`image` recorded in `browser-result.json`; its ownership ID differs from the
source container's ID. Browser container logs are capped at 8 MiB.

`browser-result.json` records phase timings, host and image identity, selected
specs and the result. `browser-artifacts/` retains logs, the Playwright JSON
report and failure traces. Empty selections, errors, retries and skipped tests
do not pass this local browser gate. The report must contain executed passing
tests from every selected file, with no extra files or contradictory summary
counts; a green summary for a partial shard is insufficient. The cold image download and clean build
cost are separate from browser test time; compare equivalent shards before
claiming a speedup.

## What runs

The command makes a self-contained Git snapshot, then checks out the complete
shallow tree with a real Linux HEAD/index, matching the source workflow. Tracked
PnP loaders and dependency archives are retained; install state, unplugged
packages and workspace builds are not borrowed from the host.

It checks the environment, runs the tracked-loader check, performs the
immutable skip-build installation, checks loader freshness, and runs the
existing formatting and source verifier. It then installs the stock pinned
kubectl/Helm tools with the existing checksum-verified installer and runs the
existing native verifier. Final checks require a clean checkout and no
workspace `dist` directories. The test registry and concurrency remain owned
by `verify-rollout-source.mjs` and its existing suite lists.

The source suite also runs the complete interrupted-recovery helper through
the real maintenance journal/reset and retirement protocol using a synthetic
Kubernetes transport. It verifies unchanged propagation of unexpected failures,
separate DELETE attempt/acknowledgement counts, cancellation, missing injection,
and one acknowledged DELETE followed by observation without replay. This is a
control-flow regression; it does not replace the real Kubernetes and packaged
actor qualification. Matched diagnostic `47782267181/1` passed that runtime
boundary with the original application images. The historical main error did
not recur and its cause remains unknown; follow the governing plan's explicit
recovery-closure review and retain the authoritative main and staging gates.

The qualification actor's final non-root runtime also runs these recovery
regressions after dependency pruning. This checks their Alpine environment
before the packaged actor is used for the mixed-version recovery diagnostic.

The tool image is built from only the wrapper, its plain-Node command helpers
and its Dockerfile. Its recipe hash, immutable image ID, selected source SHA
and tree are recorded separately. The container receives only its read-only
Git snapshot and its own result directory. It receives no original checkout,
host home, Docker socket or cloud credentials. Effective cgroup v1/v2 memory,
CPU quota, CPU affinity and Node processor visibility are checked.

| Boundary                                              | Limit                                   |
| ----------------------------------------------------- | --------------------------------------- |
| Admission and cached/cold tool-image preparation      | 5 minutes, separate from the job        |
| Source snapshot through completed source/native job   | 8 minutes total                         |
| Host snapshot and container checkout                  | 5 minutes, also bounded by the job      |
| Native tool setup and native tests                    | 2 minutes each, also bounded by the job |
| Owned container settlement and temporary-file cleanup | 1 minute total after failure/completion |

These are limits, not speed promises. A local container shares Docker/WSL's
kernel and cannot reproduce GitHub's whole VM or every hosted integration.

## Read the result

`artifacts/local-ci/<run>/summary.json` records the source, wrapper, engine,
phase status/duration, container exit and cleanup. `runtime/result.json`
contains the in-container phases and actual tool/resource observations.
`preparation.log` and `job.log` hold bounded command output when available.
Command output above the bound fails the run; missing evidence never counts
as success. A preparation timeout may leave only the recorded phase error.
Host and Linux process-stage command logs are written as bounded output
arrives, so cancellation and output-limit failures retain the preceding
diagnostics. Log-sink failure stops the owned command; it does not hide a
pre-existing cancellation. All parsed result artifacts must be bounded regular
files. An invalid process result remains secondary to an existing process failure.

Exit zero requires all phases, the observed container exit and cleanup to
succeed. A passed source phase alone is insufficient. The summary explicitly
marks this as a local diagnostic and is not a release-admission artifact.

On failure, read the first failed phase and preserved diagnostics before
repeating anything. Ctrl+C cancels the current command and enters the same
independent cleanup path. A lost Docker reply is reconciled by this run's
unique ownership label and actual container IDs; creation and tests are not
replayed. Cleanup errors remain separate from the original failure. If
cleanup is unconfirmed, the local snapshot/context are retained for inspection.

For an interrupted host process, use the exact `runId` in the summary to find
its container:

```powershell
docker --context desktop-linux ps -a --no-trunc --filter label=com.rivet.local-source.run=<runId>
docker --context desktop-linux inspect <containerId>
```

Only after matching the recorded label and image may that exact container be
removed. Do not prune Docker globally or remove unrelated containers. Cached
tool images are intentionally retained for subsequent runs.

## Maintain and validate the adapter

The adapter deliberately supports the reviewed source workflow, shared Yarn
setup and native installer. A change to any of those files produces an
unsupported-contract error until the commands, pins, phases and limits are
reviewed together. Their fingerprints in `supportedContracts` are an explicit
compatibility boundary, not an instruction to blindly update a hash.

Fast tests are included in the existing source suite:

```powershell
node --test scripts/ci/rehearse-source-contracts.test.mjs scripts/ci/rehearse-browser-contracts.test.mjs scripts/ci/rehearse-release-contracts.test.mjs scripts/ci/local-command.test.mjs
```

The real Docker fixture is opt-in so the source suite never starts nested
Docker. It uses the prepared image ID from a run's summary and checks fresh
Git/PnP state, repeat use, package-cache rejection, wrong tool identity,
cancellation and lost acknowledgement with short commands:

```powershell
$env:RIVET_LOCAL_SOURCE_DOCKER_TESTS = '1'
$env:RIVET_LOCAL_SOURCE_TEST_IMAGE = '<summary.wrapper.image>'
node --test --test-name-pattern 'real Docker' scripts/ci/rehearse-source-contracts.test.mjs
```

Unset these variables afterward. A missing Docker capability in an explicitly
requested Docker test is a failure, not a skip. No hook, new CI workflow or
automatic dispatch is installed by this tool.
