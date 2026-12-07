# Clean local source checks

Run the existing source/native CI job against a committed revision, with a
fresh Linux checkout and installation. This is local diagnostic evidence;
GitHub checks and release qualification still run independently.

## Run

Use plain Node on the host; no working Yarn installation or compiled workspace
is required to start the command. The validated host is Windows with Git and
Docker Desktop's local Linux engine. Allow Docker at least four CPUs and 16 GiB
of memory. Node 22 or newer is required on the host; the test container uses
the source job's pinned Node 24.22.1 on Ubuntu 26.04, Linux/amd64.

```powershell
$sourceSha = git rev-parse HEAD
node scripts/ci/rehearse-source-contracts.mjs --sha $sourceSha
```

The SHA must be a complete lowercase commit ID. The command checks that exact
commit, including when it predates the wrapper. Uncommitted edits, ignored
build output and the host installation are excluded. After editing code,
do not attribute an earlier committed-source pass to the new work.

Optional arguments are `--context` for another local Docker context and
`--output artifacts/local-ci/<new-name>`. Remote Docker endpoints are rejected.
An output directory must be new and directly inside `artifacts/local-ci`;
existing evidence is never overwritten. `--help` does not start Docker.

## What runs

The command makes a self-contained Git snapshot, then checks it out with a
real Linux HEAD/index and the source workflow's sparse projection. Tracked
PnP loaders and dependency archives are retained; install state, unplugged
packages and workspace builds are not borrowed from the host.

It checks the environment, runs the tracked-loader check, performs the
immutable skip-build installation, checks loader freshness, and runs the
existing formatting and source verifier. It then installs the stock pinned
kubectl/Helm tools with the existing checksum-verified installer and runs the
existing native verifier. Final checks require a clean checkout and no
workspace `dist` directories. The test registry and concurrency remain owned
by `verify-rollout-source.mjs` and its existing suite lists.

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
node --test scripts/ci/rehearse-source-contracts.test.mjs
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
