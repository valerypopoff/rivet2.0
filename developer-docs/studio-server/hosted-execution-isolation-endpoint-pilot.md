# Hosted execution: real endpoint pilot

Status: historical development-only pilot, 2026-11-27. Its measured process
candidate failed the then-current no-endpoint-slowdown requirement. The user later
approved a small measured increase and completion of the serving implementation.
Current code, measurements and open release gates are in the
[implementation report](./hosted-execution-isolation-candidate.md) and
[completion plan](./hosted-execution-isolation-plan.md). Statements below describe
the pilot at that time, not the current normal server composition.

## What now runs through the real route

`createWorkflowExecutionRouters` accepts a composition-time session factory. Its
default still constructs the existing `createHostedProcessor`/`ExecutionSession`;
there is no environment flag, request parameter or automatic fallback. Default
settings/recorder-option reads retain their ordering around processor preparation.

The development-only `src/scripts/hosted-isolation/endpoint-session.ts` factory
uses a prewarmed child for generated local projects. `endpoint-pilot.ts` invokes
the actual published endpoint, filesystem publication/revision selection,
environment settings, body parser, admission, evidence and recording owners.
The child uses the managed Code runner's real library preparation, with an empty
owned local library installation. The parent remains the settings authority.
Each request carries its freshly resolved project, path, settings and context.

The behavior checks cover:

- JSON output including Dates, Buffers and `toJSON`, request input and headers.
- Settings updates and republishing the same project while reusing a child.
- Authorization rejection before dispatch, and actual readable persisted recordings.
- Early HTTP response with a live background branch: the active execution and
  admission slot remain owned; another request receives the existing 429.
- An actual infinite Code loop: an independent API request still completes, and
  shutdown cancellation releases the execution only after the child exits.

The checks exposed and fixed a pilot cleanup defect: after serializing a capture,
the child must release its recorder's memory reservation. Reuse now asserts that
no capture reservation remains. This is a development-tool fix; the production
recording pipeline already owns its own release.

Process-global persistence alone is not a newly introduced fault: it also exists
in the current direct runtime. It is not a reason to require a fresh process for
every root. Reuse still needs proofs for run authority, outstanding service work,
descendants and cleanup before production activation.

## Measured result

The first Linux campaign used Node 24.22.1, a cached immutable API image,
2 CPUs/4 GiB, one prewarmed child with an 8-MiB semi-space, concurrency one, five
alternating pairs and 10,000 measured requests per path per fixture. Both paths
used the same route/storage owners, release and settings work, payloads and
recording configuration. Startup was outside the timed samples. Responses and
physical settlement were both checked. Raw samples are in the Git-ignored
`artifacts/hosted-isolation-endpoint-20261127/measurement-linux.json`.

| Recording disabled, full response | Direct p50 | Process p50 | Direct p95 | Process p95 |
| --------------------------------- | ---------: | ----------: | ---------: | ----------: |
| No Code node                      |   1.150 ms |    1.442 ms |   1.860 ms |    2.336 ms |
| Trivial Code node                 |   1.326 ms |    1.707 ms |   2.094 ms |    2.910 ms |

Median latency increased in all five pairs for each fixture. The aggregate p99
improved for trivial Code and worsened for no-Code; that mixed tail result does
not cancel the slower medians. Throughput also fell in every paired block.
These are local observations, not production latency predictions or a claim of
final simultaneous statistical qualification. They are enough to reject
activation of this candidate under the current strict contract.

Recording-enabled runs separately drain actual persistence between requests to
avoid interpreting queue overload as normal-workload performance. The runner
checks the recording drop/failure counters and memory reservations as well as
HTTP success. Five more alternating pairs, 1,000 measured requests per path per
fixture, also failed the latency requirement:

| Recording enabled, full response | Direct p50 | Process p50 | Direct p95 | Process p95 |
| -------------------------------- | ---------: | ----------: | ---------: | ----------: |
| No Code node                     |   2.419 ms |    3.177 ms |   3.175 ms |    4.009 ms |
| Trivial Code node                |   2.540 ms |    3.305 ms |   3.338 ms |    4.045 ms |

No recording persistence drops/failures or retained capture reservations were
observed. This campaign used the final capture-cleanup code and retained its
source hashes in `source.json`; results/raw samples are in
`measurement-recording-linux.json`. Its smaller diagnostic sample does not
qualify p99. The earlier unrecorded campaign preceded that recording-only cleanup
fix; it is retained as diagnostic evidence, not final-source qualification.
The comparison control is the current direct implementation with the prerequisite
repairs, not a separately deployed shipping baseline. A full two-baseline,
multi-concurrency qualification remains outstanding and cannot make this failed
local gate a pass.

## Reproduction and limits

From the repository root, with the pinned Node runtime:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:endpoint:verify
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:endpoint:benchmark
# Bounded recording diagnostic; this sample count does not qualify p99.
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:endpoint:benchmark --recordings --samples-per-pair=200
```

Use the documented Linux container envelope for comparable measurements, and
run heavy jobs sequentially. `--report=<path>` preserves raw observations;
exit status 2 means the latency gate rejected the candidate, not a functional
test pass. Even favorable estimates report `not-established` rather than success:
this pilot is not the full confidence, sustained-load or production acceptance.

Only generated projects are supported here. Parent service adapters, arbitrary
plugins/native libraries, large request/recording transport, descendant cleanup,
real WebSocket action dispatch, managed-storage capacity and all remaining
hosted consumers are unqualified. The existing diagnostic 8-MiB request ceiling
is not a change to the production endpoint's body limit. No production defaults,
deployment guards, safety windows, admission limits or timeouts were relaxed.

The next implementation must resolve the observed dispatch/transport overhead
under the existing latency contract, or obtain an explicit revised performance
requirement. Do not call the production issue fixed or build and enable the
remaining broad integration on the strength of passing small behavior fixtures.

## Final verification of this change

The results below describe the earlier diagnostic pilot. For the subsequent
unactivated implementation and fresh checks, see the
[process candidate](./hosted-execution-isolation-candidate.md). They must not be
counted again as qualification of the newer runtime.

- API TypeScript build, changed-source typed lint, formatting, documentation links
  and the repository test-style check passed.
- The endpoint/runtime-policy/managed-Code/lifecycle suites passed 70 tests;
  one existing Windows filesystem-link test was skipped on that platform.
- Final child-process and thread fixtures passed four and eleven check groups
  respectively on Node 24.22.1/Linux, including capture cleanup and cancellation.
- Two headless browser checks passed: physical web-app cancellation ownership,
  and actual endpoint background work followed by recording playback.

The negative latency result remains a failed gate. These functional checks do
not override it, qualify the incomplete service adapters or establish production
performance.
