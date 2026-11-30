# Hosted execution qualification campaign

This is the predeclared local campaign for the final isolation runtime, agreed
on 2026-11-27. Production deployment is a separate gate. Preserve raw failed
runs; a rerun is a new measurement, not a replacement for an unfavorable sample.
The starting repository commit was `0b8e71ce150b1939ac9284470aeea4981a557918`.
Both the taskkill shutdown dependency and unreferenced replay scheduling were
already present there.

The full campaign and its focused confirmation are complete and valid.
**Local qualification is complete with the user's explicit acceptance of the
measured recorded-Subgraph p99 bounds on 2026-11-28.** The strict analysis remains
86 of 90 checks passed; preserve that result alongside the
[acceptance decision](#accepted-local-qualification-2026-11-28). Production
release qualification and deployment remain separate gates.

## Completed campaign result (2026-11-28)

The frozen ten-pair campaign completed in 2 h 54 min 51 s on image
`sha256:502e18ffea034d6bc43af01c04cc0448ccfcb7f0018d043172e622cde15b2767`.
All 280,000 measured requests and 176,000 retained recordings passed; every
recording was readable, all twenty targets exited cleanly, and no OOM event,
capture rejection, recording drop, remaining database pool or invalid generator
phase occurred. The earlier direct-writer overflow did not reproduce. Normal
campaign memory peaks were 628,654,080 bytes direct and 3,587,723,264 bytes isolated,
under the declared 8-GiB limit; maximum-body pressure remains a separate result.

**Latency qualification failed: 82 of 84 comparisons passed.** Every pooled
added-latency estimate was below 3 ms (the largest was 2.359 ms), but the
predeclared simultaneous confidence gate also has to pass. Only recorded
cross-project Subgraph p99 failed:

| Milestone     | Pooled added p99 | Simultaneous upper bound | Required |
| ------------- | ---------------: | -----------------------: | -------: |
| First byte    |         2.330 ms |                 3.240 ms |   < 3 ms |
| Full response |         2.338 ms |                 3.271 ms |   < 3 ms |

The full-response per-pair p99 differences ranged from 1.811 to 3.885 ms.
These are valid failed bounds, not invalid traffic or a demonstrated recording
failure. Do not round them into passes, discard the unfavorable pairs, change
the family/bootstrap method or automatically rerun the full matrix. Diagnose
the remaining recorded-tail cost before deciding on any implementation change.
Receipts are in `full-campaign-parent-custody/` under the ignored campaign root;
`analysis.json` and `campaign-status.json` explicitly retain failure.

A bounded ordering diagnostic on the unchanged image then completed 1,000
recorded-reference requests. Complete, run-bound queue/foreground markers place
parent queue registration after foreground delivery in 999 cases; synchronous
queue registration p99 was 0.052 ms. This does not support changing the existing
scheduling delay to fix the confidence miss. Serialization markers were present
for only 934 measured runs because the wrapper follows async context; do not
claim complete serialization ordering or interpret missing markers as zero.
Capture-end markers were also unavailable. These observations do not prove that
other storage work can never contend. Preserve `profile-final-foreground-order/`
as diagnostics, not acceptance timing. No production code was changed from this
probe.

The user authorized one focused confirmation on 2026-11-28, keeping the strict
3-ms gate and all safeguards. The initial campaign remains failed. This is an
evidence follow-up, not permission to change the scheduler, omit unfavorable
pairs, loosen the latency gate or activate production.

## Focused confirmation protocol (2026-11-28)

Freeze this protocol, analyzer and evidence inventory before collecting data:

- Twenty fresh matched pairs, alternating direct/process order, on the exact
  same immutable image, PostgreSQL and MinIO images. Each target starts with
  fresh, identical managed fixtures. Measure only the recorded `reference`
  workload: 1,000 requests at 20 offered requests/second. Both drivers still
  receive 2,000 plain and 2,000 Code warmup requests at 100/second, then the
  existing 100-request per-phase warmup in bounded batches. The targeted run
  omits the other workload phases; it is fresh confirmation of this fixture,
  not a claim that the original mixed-phase campaign passed.
- Keep 32 published workers, 2 CPUs, 8 GiB RAM, 512 PIDs and no swap, with a
  separate generator cgroup and external disposable stores on a private network.
  Keep all request, custody, cancellation, settlement and shutdown deadlines,
  recording budgets and the 100-pending writer limit unchanged. No profiling,
  builds or other suites alongside measurements.
- Every target must retain and decode all 1,100 root plus 1,100 child recordings,
  with no errors, dropped/rejected captures, OOM event or remaining pool. The
  generator still needs p99 dispatch lag <= 5 ms and maximum <= 50 ms. Stop the
  study on the first invalid phase; retain its evidence and clean up its owned
  resources. No automated retry or extension based on interim latency.
- Freeze hashes of every original raw phase, server/container receipt,
  manifest and original result. Validate those hashes before and after analysis.
  The original `analysis.json` is never overwritten. Verify the ordinary
  analyzer still reproduces it exactly from raw evidence.
- Recompute the original matrix with a **252-bound Bonferroni correction**:
  three possible 84-comparison families for initial, combined and fresh-only
  analyses. This also allows for choosing the focused case after the first
  result; it tightens the original 84-bound correction. The allocation follows
  the [Bonferroni simultaneous-interval principle](https://itl.nist.gov/div898/handbook/prc/section4/prc473.htm).
  The original bootstrap assumptions and estimated, rather than guaranteed,
  coverage still apply.
- For the other 78 comparisons, retain the original ten pairs and require their
  stricter bounds to pass. For all six recorded-reference comparisons (median,
  p95 and p99, first-byte and full response), combine **all ten original pairs
  with all twenty fresh pairs**. Also require all six comparisons on the twenty
  fresh pairs alone. No old pair is discarded and no metric is selectively
  replaced. Both pooled added latency and the one-sided upper bound must remain
  strictly < 3 ms for all 90 final checks, at per-bound alpha `0.05 / 252`.
- Keep the same fixed-seed 100,000-resample paired-block percentile method.
  Do not change the seed, count, family, sample size or gate after collection.
  One completed follow-up yields a final pass/fail verdict; another unchanged
  measurement loop is not authorized by this protocol.

Shared validation/statistics live in `qualification-evidence.ts`; the source-owned
`qualification-analysis.ts --focused <directory>` command validates both studies
and writes a separate `focused-analysis.json`. Its existing `--self-test` gate
also covers retained old pairs, fresh-only failures, weaker-correction rejection,
frozen-evidence tampering and stale-pass invalidation. These are analysis tools;
the serving runtime and stored-recording format are unchanged.

## Focused confirmation result (2026-11-28)

The frozen twenty-pair follow-up completed in 1 h 21 min 1 s on the unchanged
image. All 40,000 measured requests and 88,000 root/child recordings passed;
all forty targets exited cleanly. There were no OOM events, recording drops,
capture rejections, remaining pools or invalid generator phases. The original
323 evidence files and frozen source/tool inputs remained unchanged throughout
measurement. All 379 serving JavaScript files matched the immutable image
byte for byte. Disposable study containers and networks were verified absent
after cleanup. This supplies local evidence only; no production rollout occurred.

**The final latency verdict is failed: 86 of 90 checks passed.** The other 78
original comparisons pass the stricter correction. Recorded-reference median
and p95 pass in both cohorts. Only p99 fails, at both milestones in the combined
thirty pairs and the fresh twenty pairs alone:

| Evidence cohort | Milestone     | Pooled added p99 | Simultaneous upper bound | Required |
| --------------- | ------------- | ---------------: | -----------------------: | -------: |
| All 30 pairs    | First byte    |         2.490 ms |                 3.245 ms |   < 3 ms |
| All 30 pairs    | Full response |         2.490 ms |                 3.254 ms |   < 3 ms |
| Fresh 20 pairs  | First byte    |         2.579 ms |                 3.542 ms |   < 3 ms |
| Fresh 20 pairs  | Full response |         2.605 ms |                 3.540 ms |   < 3 ms |

Every pooled added-latency estimate is below 3 ms, including the fresh-only
checks; the maximum is 2.605 ms. That does not satisfy the predeclared bound
requirement. Across the initial and focused campaigns, all 320,000 measured
requests and 264,000 verified recordings passed. Focused campaign memory peaks
were 496,672,768 bytes direct and 3,644,309,504 bytes isolated, below the unchanged
8-GiB target. Maximum-body pressure remains a separate result.

Fresh pair 15 has the largest full-response per-pair p99 difference: 5.977 ms
(5.415 ms direct versus 11.392 ms isolated). It has no failed request or invalid
dispatch timing: isolated generator p99/max lag were 1.934/2.022 ms, peak
in-flight requests one, and peak pending recording writes five. These receipts
do not identify the cause of the tail variation, and the pair must not be
discarded. CPU averages and queue samples cannot exclude brief contention or
establish a garbage-collection or scheduling cause.

Preserve `focused-confirmation/focused-analysis.json`, `study-status.json`,
`study-summary.json` and the raw receipts under the ignored campaign root. The
original failed `analysis.json` remains intact. The focused analysis tooling
passed TypeScript, its expanded self-tests and exact reproduction of the
original analysis before timing. No serving code, capacity limit, timeout,
capture budget or observation window was changed for this study. Do not repeat
or extend this unchanged study to obtain a pass. Any further implementation
work needs a demonstrated cause followed by a new, predeclared qualification
for the changed runtime. The subsequent user acceptance below closes the local
performance blocker without changing these measured results.

## Accepted local qualification (2026-11-28)

After reviewing the failed strict gate, the user explicitly accepted the
reported recorded-Subgraph p99 upper bounds of **3.25 ms combined and 3.54 ms
fresh-only** and instructed us to finish. This accepts the actual unrounded
values retained in `focused-analysis.json`, for both first-byte and full-response
p99 checks. **Local qualification is therefore complete with an approved latency
exception**, rather than a numerical pass of the original strict test.

The acceptance applies to image
`sha256:502e18ffea034d6bc43af01c04cc0448ccfcb7f0018d043172e622cde15b2767`
and the frozen campaign workloads, settings and 2-CPU/8-GiB deployment target.
All other 86 latency checks retain their strict < 3-ms requirement. All 320,000
measured requests and 264,000 recordings passed. Existing correctness,
admission, access, custody, recording, cancellation, physical-settlement and
shutdown safeguards remain mandatory. The source of the p99 variation remains
unproven; acceptance closes the measured cost decision.

Keep the original failed reports and raw evidence intact. A separate ignored
`focused-confirmation/qualification-acceptance.json` binds the decision, exact
four accepted comparisons, immutable image and hashes of the analysis/evidence
receipts. The strict analyzer and its default threshold remain unchanged.
Future runtime changes require their own validation and acceptance; the
decision is scoped to this measured candidate. No further unchanged timing
campaign is needed to complete this local qualification.

Committed-release CI, representative staging acceptance, the installation-owned
8-GiB configuration, guarded production rollout and normal observation remain
release gates. No deployment or installation-specific configuration change was
performed as part of accepting the local result.

## Acceptance

- Default added-client-latency ceiling: **less than 3 ms** at the median, p95
  and p99, following the user's revised acceptance on 2026-11-27. The scoped
  recorded-Subgraph p99 exception above was accepted on 2026-11-28. The earlier
  1-ms median / 2-ms tail ceiling is historical. Measure response
  headers and complete response bodies against the direct runtime, with the same
  routes, fixture contents, settings, storage and offered traffic.
- No new errors, timeouts, rejections, missing or unreadable recordings. Keep the
  published 32-worker limit and four control workers. No safety timeout changes.
- Current deployment target: immutable Linux API image, two CPUs, 8 GiB RAM,
  512 PIDs, swap disabled. The original constrained 4-GiB profile remains
  reproducible and its large-body failures remain failures. The revised memory
  profile follows the 2026-11-28 pressure checks below; it preserves CPU, run
  admission and all transport/recording limits, with a larger RAM requirement.
  Set Docker `--memory-swap` equal to `--memory`; the default permits extra swap
  and cannot establish the intended memory envelope. Generator:
  separate container/cgroup sharing only the target's loopback network namespace.
  No builds or browser/deployment test suites during timing measurements.
- The primary API-route comparison uses disposable PostgreSQL and object
  storage, matching the production storage mode. Both services run outside the
  constrained API container on a private Docker network without Internet access.
  A separate filesystem wiring run is retained as local-storage evidence.
  Neither mode establishes live-provider or production-host performance; the
  production-release gates remain independently necessary.

Latency acceptance decisions do not relax recording, capacity, ownership,
cancellation, memory or deployment checks. Failed strict reports retain their
measured verdict; the approved exception is recorded separately. Historical
samples from the removed batching experiment do not qualify the retained code.

A bounded recheck of the restored runtime used 2,000 measured requests per
driver for each of the two borderline cases, with the same image, resource
limits, warmup and traffic rates. Full-response added latency was:

| Case                                       |   Median |      p95 |      p99 |
| ------------------------------------------ | -------: | -------: | -------: |
| Eight sequential Code nodes, recording off | 0.519 ms | 0.794 ms | 1.189 ms |
| Cross-project Subgraph, recording on       | 2.772 ms | 3.039 ms | 3.069 ms |

All 8,000 measured requests passed, all 8,400 expected recordings (including
warmup and child recordings) were readable, and both targets exited cleanly
without OOM events or remaining database pools. These are one-pair point
estimates, not the completed statistical campaign. The recorded case is close
to the new ceiling but does not establish a strict sub-3-ms tail bound. Do not
round it into a pass or infer a material regression from the roughly 0.07-ms
excess in this short sample. Raw evidence
is in `budget3-screen/` under the Git-ignored campaign directory.

A subsequent three-pair screen at the explicit 8-GiB target added
2.694/3.048/2.805 ms at full-response median/p95/p99. All 6,000 measured requests
and 13,200 expected recordings passed; all six targets exited cleanly. The p95
point estimate still failed the strict ceiling, so the full campaign was not
started. Preserve `recorded-screen-eightg/` as failed performance evidence.

The provisional removal of the encoded child queue-acknowledgement wait did not
demonstrate a useful improvement. The two-pair screen in
`recorded-screen-deferred/` added full-response median/p95/p99 overhead of
2.694/3.097/3.244 ms. All 4,000
measured requests and 8,800 expected recordings passed, and all four targets
settled cleanly. Keep that performance failure.

A subsequent worker-timer deferral passed its short latency screen but had a
safety gap: following synchronous Code could prevent the timer from sending child
metadata. Parent custody must include metadata as well as bytes before the graph
continues. Both provisional implementations and their tests were removed; their
receipts remain in `recorded-screen-next-turn/` and `rejected-deferred-queue/`.
A real-process negative control reproduces the gap while the following Code
node blocks the worker. Do not qualify that implementation from its favorable
timing result.

The retained handoff transfers child metadata in the acknowledged
`capture.accept` operation. The worker then discards its copy and awaits the
existing `capture.end`. After releasing the temporary-copy turn, the parent owns
a referenced callback, yielding two milliseconds for ready foreground I/O, to
register the child recording. This removes
the separate metadata round trip without relying on the worker event loop.
Accepted queue work remains in the parent service ledger through physical slot
settlement, under the original request context. After confirmed child loss,
settlement also registers accepted metadata whose final release message was
lost. Duplicate registration, foreign turns and attempts to steal child captures
as root captures are rejected. Capture limits, permission checks and cancellation
windows are unchanged. Private parent/child protocol version 3 rejects mixed
implementations; stored recordings retain their existing format.

Focused checks cover lost custody acknowledgements, lost final release,
concurrent settlement, callback failure and cancellation. A real-process
regression requires child recording registration while subsequent synchronous
Code is still blocking its worker. Fresh timing and final-image qualification
remain required for this handoff.

The first packaged handoff used `setImmediate` for that callback. Its two-pair
screen still added 2.599/3.066/3.133 ms at full-response median/p95/p99. All 4,000
measured requests and 8,800 expected recordings passed, but the latency screen
failed. A separate ordering probe observed parent queue registration before
foreground delivery in all 200 measured cases. The short parent scheduling yield
is measured separately; it changes no custody or settlement deadline.

A bounded recovery test also reproduced a false capacity rejection: dead-worker
raw credits remained charged while recovered child metadata was retained. Those
credits now release after both guardian termination and process exit are proven,
before parent custody drains. Accepted operations still retain the execution and
slot until settlement. The regression fails before that order correction and
passes afterward; unknown physical settlement still keeps credits fenced.

The final local image is
`sha256:502e18ffea034d6bc43af01c04cc0448ccfcb7f0018d043172e622cde15b2767`.
All seven packaged contract groups, the Windows real-process contracts, 47
focused tests and the three required headless browser journeys passed. The
four-way body boundary and recording-capacity checks also passed on this image,
with isolated peaks of 6,402,490,368 and 6,118,735,872 bytes respectively. These
receipts are in `custody-yield-image-checks/`, `body-parent-custody/`,
`capacity-parent-custody/` and `browser-final.txt` under the ignored campaign
directory. They do not establish the remaining normal-load latency bound.

The same final image passed published admission/capture checks at 1, 4, 16 and
32 workers, plus 32 CPU-busy workers. Every admitted run retained its recording;
request 33 was rejected at the configured 32-run limit. Peaks for the 32-worker
payload and CPU-busy cases were 3,612,217,344 and 3,450,736,640 bytes. The complete
managed control backend plus its separate editor passed four API runs and the
expected retryable rejection of a fifth in a 1-GiB container, with a measured
838,967,296-byte lifetime peak. These results are in `final-capacity/` and
`final-control-managed/`. They establish the exercised capacity and settlement
contracts, not every possible combination of maximum bodies or native libraries.

Fresh current-source managed suites also passed: asynchronous endpoints and
Hosted Evaluations (including lost acknowledgements and physical worker loss),
scheduled-run claims/recovery, and independent-process published-setting
propagation with notification loss, database outage and drain preservation.
Receipts are `final-async-managed.txt`, `final-scheduled-managed.txt` and
`final-published-execution-managed.txt`. Workflow policy, local documentation
links, targeted formatting and all 18 CI-performance tests passed before the
next timing screen. No other build or test suite runs alongside timing.

The next two-pair recorded-reference screen was **invalid**, rather than a
performance pass. Its first matched pair added 2.062/2.260/2.344 ms at
full-response median/p95/p99 and both isolated targets retained all recordings.
However, the final direct target overflowed the unchanged 100-pending recording
writer: all 1,000 HTTP requests succeeded, but the drop counter increased by 104
events. That counter is not a count of unique missing recordings. Preserve all
four targets in `recorded-screen-custody-yield/`; do not select only the passing
targets for qualification.

The overflow has not been reproduced or explained. Direct-only follow-ups at
the same 20 recorded requests/second passed with both an explicitly initialized
MinIO volume and the original writable-layer layout; neither layout is a
demonstrated fix. A longer, instrumented original-layout run passed 2,000
measured requests and all 4,200 expected root/child recordings, with a peak queue
of three and no remaining writes. During that diagnostic the API, PostgreSQL
and MinIO were below their CPU and memory limits. Its operation timings are
diagnostic evidence, not acceptance latency. Retain `storage-layout-baseline/`,
`storage-layout-baseline-retry/` and `writer-profile-original/`, including the
first volume-permission failure. Do not raise the queue limit, lower the offered
rate, disable durable writes or attribute the earlier failure to a storage
layout without evidence. The qualification harness now includes pending/active
writer counts in resource samples and preserves phase timestamps on failure.

The subsequent unprofiled `recorded-screen-final-check/` completed both pairs:
4,000 measured requests, all 8,800 expected recordings, valid generator lag and
four clean target exits. Pooled added full-response median/p95/p99 latency was
2.092/2.586/2.905 ms; first-byte latency also passed the strict point ceiling.
One pair's full-response p99 difference was 3.461 ms, so the pooled screen is
not proof of the simultaneous confidence bound. It permits the frozen full
campaign; it does not erase the earlier overflow or performance failures.

## Closure assessment

The implementation addresses authored Code blocking its API process: normal
server composition selects child-process execution for API-owned endpoints,
web-app actions, scheduled runs and hosted Evaluations. There is no automatic
direct-execution fallback after failure. The retained real-loop, cancellation,
recording, parent-loss, Windows shutdown and debugger receipts establish the
specific behavior they exercised. The follow-up did reproduce a 4-GiB memory
regression and a recorded-load latency miss, detailed here. Neither is erased by
passing behavior checks. Live production has not been changed or qualified.

The local implementation and qualification are complete with the explicit
latency acceptance above. The four recorded-Subgraph p99 bound failures remain
in the strict report and are accepted for this candidate. All other checks and
all safeguards remain unchanged. No additional local implementation or unchanged
load campaign is required to resolve that accepted performance tradeoff.

Keep the production issue open until these release gates are complete:

- Qualify the explicit 8-GiB published-worker target and installation-owned
  release configuration. Four maximum-size unrecorded uploads passed repeated
  boundary checks with a 6,149,963,776-byte peak; the 4-GiB profile failed under
  overlap. Maximum-body recording capacity behavior also passed in both runtimes;
  the final handoff image also passed both pressure checks before representative
  deployment qualification. The complete local
  control backend plus editor already passed four concurrent runs at 1 GiB;
  that result need not be rediscovered as missing local coverage.
- Run committed-release CI, representative staging acceptance, guarded rollout
  and production observation for the accepted runtime. Preserve its tested
  settings and 8-GiB execution target. Passing local qualification alone does
  not close these release gates.

The closure sequence is bounded: the two-pair `recorded-screen-final-check/`
passed without restarting it or changing inputs, followed by one frozen full
campaign, an ordering diagnostic and the authorized focused confirmation.
Both valid timing studies failed their declared confidence gates; the user
subsequently accepted the measured exception. Do not run another unchanged
measurement loop. Existing evidence does not establish the cause of the
recorded-tail variation or justify a scheduler change, architecture rewrite or
weaker safeguards. Future code changes need a confirmed cause and fresh
qualification with explicit latency acceptance, the full workload matrix,
all safety/validity checks and appropriate accounting for prior analyses.
Committed-release CI, staging and production remain later release gates.

The original-runtime recording-writer overflow at 100 recorded requests/second
and the single unexplained Windows CIM inventory failure remain separately
tracked observations; neither was established as an isolation regression.

## Normal offered-load comparison

### Large-body concurrency follow-up (2026-11-28)

A fresh bounded comparison found a confirmed regression: two concurrent
100-MiB requests passed in the direct runtime (1,150,341,120-byte peak), while
the 32-worker isolated runtime was OOM-killed in the same 4-GiB no-swap
envelope. The failed containers and diagnostic variants are retained under
`artifacts/hosted-execution-qualification-20261128/`. Initial-old-space and
startup-GC diagnostics did not resolve it and are not serving configuration.

Memory sampling located the failure during upload parsing/input handoff before
foreground response delivery. A combined copy-reduction/smaller-nursery
experiment passed two overlapping uploads, but four still OOM-killed the 4-GiB
container. All provisional response framing, streaming-reader, buffer-detachment
and nursery changes were removed. That memory experiment kept protocol version
2, the eight-MiB worker semi-space setting and the existing body reader. The
separate child-metadata handoff described above subsequently advances the
private protocol to version 3; the nursery and body reader remain unchanged.

The original direct runtime passed four simultaneous 100-MiB uploads with a
1,571,528,704-byte peak. The unchanged isolated runtime passed that diagnostic
with an explicit 8-GiB envelope, peaking at 6,183,047,168 bytes, with all four
responses exact, a subsequent healthy request, zero OOM events and clean
process/database settlement. This establishes a larger RAM requirement for the
32-worker profile; it does not satisfy the old 4-GiB gate or the remaining
latency campaign. The production example now requests 8 GiB; installation-owned
release configuration must explicitly select that target before qualification
or rollout. No live production resources have been changed here.

The source-owned boundary runner then passed at concurrency four: four uploads
just above 8 MiB, twelve 100-MiB requests in three batches, four rejections one
byte above 100 MiB, and a healthy small request afterward. Exact response values
and physical settlement passed; peak cgroup memory was 6,149,963,776 bytes in
the explicit 8-GiB profile. The target exited zero without an OOM event or
remaining database pools. This is pressure/compatibility evidence. Maximum-size
requests have material copy/IPC costs; these timings do not establish a
universal sub-3-ms overhead for large bodies. The latency gate applies to the
declared normal-load matrix and remains incomplete.

`qualification-server.ts` accepts `--memory-mib=4096` (the default) or
`--memory-mib=8192` and checks the real cgroup limit. Analysis also requires an
explicit `--memory-mib=8192` for an 8-GiB campaign and checks every server receipt
against its declared manifest. It cannot silently mix the two profiles.
`verify-hosted-execution-body-limit.mjs` supports `--concurrency=1|2|4` and both
drivers, retaining exact hashes, the 100-MiB boundary, absolute request deadlines
and physical settlement checks. The existing 64-MiB per-capture recording limit
also applies to maximum-body diagnostics: compare explicit capacity-unavailable
evidence with the direct runtime rather than weakening that limit or requiring
an impossible complete 100-MiB capture.

The recording-capacity check then passed four simultaneous 100-MiB requests in
both runtimes with managed storage. Every request succeeded; each retained a
successful execution outcome with explicit `capacity` recording-unavailable
evidence. Peak API-container memory was 1,876,107,264 bytes direct and
6,164,688,896 bytes isolated, with a healthy follow-up, no OOM events, zero
remaining database pools and clean exits. The diagnostic explicitly includes
unavailable evidence in catalog reads; ordinary lists omit it by default. Its
`expectedCapacityUnavailable` class is rejected by normal-load analysis, which
still requires every expected recording to be available and readable. The first
attempt omitted that catalog flag and failed in the new harness; preserve it
alongside the successful retry in `recording-capacity-eightg-retry/`.

The source-owned entry points are
`packages/studio-server-api/src/scripts/hosted-isolation/qualification-server.ts`
and `qualification-load.ts`. A server is reused within a block, then discarded;
each pair receives fresh, identically generated storage. There is no per-request
recording drain. Each phase checks counts before/after; final shutdown decodes
every retained recording.

Primary fixtures: `plain` (no Code), `code` (identity Code), `sequential` (eight
Code nodes), `reference` (published cross-project Subgraph), `service` (the real
parent-owned stored-value service), `tail` (foreground response with a 25-ms async
tail), and `payload` (4-KiB request padding and a 4-KiB output).

Run all seven with recordings off/on, at 100 offered requests/second without
recording and 20 with recording, with 1,000 measured requests per phase. The
recorded rate was revised using direct-only calibration after the original
100-request/second baseline failed; this happened before candidate measurements.
The overload finding remains open below. First warm both servers with 2,000
unrecorded requests each to the plain and Code fixtures, at 100 requests/second.
Then each primary phase sends 100 warmup requests in batches bounded by
the configured worker count, settling each batch. This warms all workers without
confusing cold preparation with steady traffic; measured requests never drain
per request or batch. Ten alternating direct/candidate
pairs provide 10,000 observations per driver/fixture/recording setting. Reverse
phase order on alternate blocks. Do not tune offered load from candidate results.
Initial 20-request wiring checks are excluded from qualification.

Retain raw first-byte/body-complete, dispatch lag and JSON decode timings,
achieved/completed throughput, errors, physical outstanding requests, final
settlement time, recording counts and cgroup CPU/memory/PID observations.
Scheduled-to-complete latency includes generator dispatch lag. Reject a timing
campaign if its generator becomes a bottleneck; report that limit instead of
attributing it to the target. The loader and offline analyzer share the same
dispatch-validity gate (p99 <= 5 ms, maximum <= 50 ms). The loader checks it at
the end of each phase, after settling recordings, so an invalid generator stops
the remaining campaign promptly. Boundary/invalid-input cases run in the
existing analysis self-test. This changes neither thresholds nor measurements.
Capacity bursts at 1/4/16/32 and maximum-payload,
replacement and saturation cases are separate behavior/pressure checks.

Report pooled percentiles and the paired block percentile differences. Apply a
one-sided 95% simultaneous bound across the 84 first-byte/full-body comparisons
(14 settings x 3 quantiles x 2 milestones): 100,000 fixed-seed paired block
bootstrap samples of mean block percentiles, with Bonferroni adjustment. Also
require the pooled percentile difference to meet the budget. Resample whole
paired blocks, never individual correlated requests. The bootstrap estimates
assume stationary, exchangeable blocks; they are not a guarantee for unmeasured
workloads. The analysis has constant-shift and adverse-block self-checks.
A favorable pooled point estimate alone does not close the statistical
gate. Saturated throughput is reported separately; at the fixed normal offered
load, both drivers must complete every offered request with unchanged admission.
Generator validity requires p99 dispatch lag <= 5 ms and maximum lag <= 50 ms;
keep all samples, including stalls, in the raw reports.

The runtime image/hash, source hashes, exact commands, resource limits and raw
reports belong in the Git-ignored campaign directory. This document is the
acceptance contract, not a claim that all listed runs have already passed.

The generator uses a keep-alive agent with the same 20-second active socket
timeout as before, reset for each request including reused connections. Giving
that custom agent an explicit timeout lets Node honor the peer's shorter idle
timeout; it retires pooled sockets before the peer's cutoff. A separate elapsed
20-second deadline covers request creation through response-body completion.
The previous socket inactivity timer alone did not enforce that bound: a local
response delivering chunks every 40 ms completed after 374 ms despite a 100-ms
inactivity setting. Keep-alive remains enabled and failed requests are never
retried. Real HTTP regressions check socket reuse, distinct active/idle timers,
and a body that keeps delivering chunks while the elapsed deadline expires.
The latter advances a test clock instead of waiting 20 seconds or changing the
production timeout. These are generator changes, not serving-runtime changes.

`qualification-analysis.ts` invalidates its current `analysis.json` before
reading campaign inputs, initially writing `passed: false` with status
`in-progress`. Invalid or missing evidence produces `passed: false`,
status `invalid-evidence`, and exit code 1. Previously a failed rerun could leave
an earlier `passed: true` report on disk. Raw inputs are retained. The existing
strict sub-3-ms boundaries and statistical checks remain unchanged. The
`--self-test` covers stale-pass rejection as well as the numerical checks.
Consumers must require both a successful process exit and a complete passing
report; missing or malformed reports cannot qualify a campaign.

The follow-up code review passed all 12 focused isolation tests, TypeScript
compilation and analysis self-checks. A synthetic complete matrix produced all
84 expected +0.75-ms comparisons; removing one phase then replaced that pass
with an invalid-evidence report and exit code 1. Missing-manifest reproduction
also changed from retaining a stale pass to writing a failed report. These
synthetic checks validate the tool only; they supply no latency qualification.
Their receipts are under `code-review/` in the Git-ignored campaign directory.

## Windows shutdown investigation

The passive reproduction retained taskkill's original `stdio: ignore`. Both
maintenance adapter tests failed again: native taskkill exited 1 while its owned
adapter was still live. The exact helper PIDs also had cancelled Win32_Process
WMI queries in Windows' operational event log. This establishes an unreliable
shutdown dependency; it does not establish why taskkill abandoned its query or
prove that the WMI provider itself was faulty. Microsoft's
[event 5858 documentation](https://learn.microsoft.com/en-us/troubleshoot/windows-client/system-management-components/wmi-activity-event-5858-logged-with-resultcode-0x80041032)
defines this code as cancellation before retrieving the full result set.

Maintenance adapters now enter the existing KILL_ON_JOB_CLOSE kernel job during
process creation. Closing the private control pipe requests termination; a zero
owner exit requires an empty job. Finite adapters may exit normally after their
descendants settle. Persistent recording-transition proxies retain their stricter
rule: spontaneous exit, even zero, is a failure. Unknown settlement still blocks
recovery, and the five-second shutdown bound remains unchanged.

The original debugger timeout occurred during late-observer replay, after the
live stream, endpoint and cost assertions had passed. An unchanged ten-run
browser campaign reproduced it twice: replay stopped before its final one or
two lifecycle events. A separate-process reader reproduced the idle replay
stall; keeping the relay's single pending `setImmediate` referenced fixed that
check. An in-process reader and polling assertions had hidden the condition by
supplying I/O wakeups. The relay still has one write in flight, the same bounded
history, the same send timeout, and cancels its pending immediate on disposal.
Full fresh browser verification is required after this source fix.

## Verified follow-up and remaining measurements

The final Windows deployment gate passed 1,402 tests with four intentional
skips, all 29 launcher checks, and both local/production Helm renders. Its
preceding full run also passed all 141 API checks. The original single CIM
inventory error is separate from the reproduced taskkill adapter failures.

The debugger change passed 27 focused tests, all ten fresh headless repetitions
of the cost/statistics journey, and the related async-recording and web-app
ownership journeys. The original five-second browser deadline was retained.
The final Linux image passed seven contract groups: replay, init, native owner,
runtime contracts, web apps, endpoints, and detached parent loss.

The first filesystem wiring checks completed all seven fixtures with recordings
off/on through both runtimes. Their short samples are diagnostic, not qualified
latency results. Managed wiring then exposed omissions in the new qualification
harness: fixture creation must use the backend facade, and teardown must dispose
runtime-library and app-settings owners as well as workflow storage. Production
already has those disposal stages. The harness now checks that no shared
PostgreSQL pools remain. Failed setup/cleanup receipts are retained separately.

The first capacity checks accepted 1/4/16/32 published runs, preserved rejection
and recording counts, and retained API responsiveness with 32 busy Code loops.
The complete managed control backend also accepted four runs while its separate
editor was active. The final-transport, no-swap repetitions are reported below.

The large-body check found a real memory regression. With all 32 workers warmed,
a single valid 100-MiB request reached the four-GiB memory ceiling. Docker's
default swap allowance initially hid the failure; the no-swap repeat recorded
an OOM event and returned HTTP 500. Startup garbage collection did not resolve
it and is not part of the implementation.

The transport had serialized each message into a validated V8 frame and then
sent that frame through a second V8 serialization in Node IPC. The updated
transport sends the same bounded frame over an owned, length-prefixed pipe.
Bootstrap registration/activation remains on its separate IPC channel. Frame
validation, byte budgets, cancellation and physical process settlement remain
authoritative. The native Linux owner closes its extra copy of the frame pipe,
so it cannot hide worker exit. Fragmented/joined/truncated frame tests cover the
new stream boundary. On Windows the asynchronous frame descriptor uses
[`overlapped` I/O](https://nodejs.org/api/child_process.html#optionsstdio),
while the existing synchronous credit descriptor remains a regular pipe. A
minimal native probe reproduced an ordinary pipe stalling at its second write;
the overlapped probe and complete Windows worker contracts passed. Cancellation
and settlement deadlines remain unchanged.

The repeatable large-request check is
`deploy/studio-server/scripts/verify-hosted-execution-body-limit.mjs`. Run it in
the separate generator container against the qualification server's readiness
file; it sends one request above 8 MiB, three consecutive 100-MiB requests and
one byte over the 100-MiB limit. Exact output hashes, expected HTTP status,
physical settlement and a subsequent small request are checked. The server
requires swap to be disabled and rejects any cgroup OOM event, including one
that kills only a worker while the container itself survives.

The final framed image passed all seven packaged contract groups and the
no-swap capacity checks at 1/4/16/32 published workers. Thirty-two recorded
one-MiB runs peaked at 3,592,105,984 bytes; 32 busy Code loops kept the control
route responsive (186 ms in that run). The complete control backend plus its
separate editor passed four concurrent runs in a one-GiB container, peaking at
847,990,784 bytes. Every expected recording was retained and readable.

The repeated maximum-body check, with recording disabled, passed at 4 GiB with zero OOM events: three
consecutive 100-MiB requests, an above-eight-MiB request, and rejection one byte
over 100 MiB. Its peak was 4,281,827,328 bytes, close to the 4,294,967,296-byte
limit. This is a narrow measured margin, not proof that every combination of
maximum bodies, native libraries and overlapping work fits that envelope.
This does not qualify a maximum-size recorded request or concurrent maximum-size
requests. Normal-load latency and final browser/managed regressions remain
separate gates.

The final transport passed all 36 focused source tests, all three required
headless browser journeys, and the complete managed async/Evaluation, scheduler
and independent-process settings suites. Those passing behavior gates do not
substitute for the latency measurement below.

## Offered-load precondition found during measurement

The first 100-requests/second diagnostic run failed in the **direct baseline**,
before any candidate measurements. All seven unrecorded workloads completed
1,000 requests without HTTP errors. The first recorded workload (`plain`)
returned 1,000 successful responses but incremented the recording-drop counter
427 times. The existing serial persistence writer reached its unchanged
100-pending-write limit. This is a count of drop events, not a reconciled count
of unique recording IDs.

The failed run remains evidence, not a latency pass. Raising the queue limit
would hide the throughput problem and is not permitted by this qualification.
A direct-only 20-requests/second calibration passed 1,000 ordinary and 1,000
cross-project recording requests with complete recordings. The revised normal
contract uses 20 requests/second for recording and retains 100 for unrecorded
traffic. It was frozen before measuring the candidate; 200-request diagnostic
phases remain excluded from the ten-pair acceptance campaign.
100 recorded requests/second remains an overload finding. Recording-throughput changes
would be a separate implementation scope, not an incidental isolation tweak.

## Latency diagnostics before the frozen campaign

The warmed, unprofiled 200-request-per-case check still exceeded the then-agreed
1/2-ms budget. In particular, recorded cross-project Subgraph requests added 3.142 ms
at the median, 4.779 ms at p95 and 5.274 ms at p99. Unrecorded Code p99 also
contained a large stall. All measured requests, expected recordings and final
owner cleanup passed. These short diagnostic samples neither pass the latency
gate nor establish a reliable tail estimate.

Stage profiling attributes part of the cross-project cost to parent-service
round trips and the child-recording handoff. That handoff reserves memory before
transfer, confirms custody before discarding the child copy, and settles the
capture turn separately from persistence. Removing those acknowledgements or
moving permission checks earlier would change the safety contract; neither was
done to improve timings. The unprofiled repeated campaign is the authoritative
latency check, and retains any failed cases rather than selecting favorable
repeats.

The first frozen campaign stopped in its fourth pair: request 600 of the final
direct-baseline unrecorded phase received `ECONNRESET`. The target still decoded
every expected recording, had no OOM event, settled its owners and database
pools, and wrote its successful server cleanup receipt. The failure path did
not capture the container's final exit code; it therefore does not establish
the full clean-exit proof. Subsequent failure cleanup captures that state too.
The entire attempt is preserved in
`campaign-keepalive-gap/`; its incomplete pairs are not a qualification result.

Inspection found that the custom load agent left idle socket timers at zero.
A probe in the pinned image confirmed zero with the original options and
4,000 ms after supplying the existing 20-second request bound, matching the
server's five-second advertised timeout minus Node's default safety buffer.
The original reset's timing is consistent with idle-socket expiry, but the
separate controlled scheduling-stall probe did not reproduce that reset; do
not claim that its exact cause was proved. The idle-lifetime configuration gap
is fixed, reuse and the active deadline are regression-tested, and future
request failures also record whether they used a pooled socket. The complete
campaign must be repeated with these frozen client settings, without mixing
samples from the earlier attempt.

## Reassessment: resolve the known blocker before another full campaign

The long repeated campaign was stopped at the user's request. Starting another
complete matrix while the targeted recording case was already over budget was
the wrong validation order. The completed first pair with the corrected client
still measured the recorded cross-project case at +2.608 ms median, +3.079 ms
p95 and +2.671 ms p99. Each driver supplied 1,000 samples for that case. These
are diagnostic point estimates from one pair, not simultaneous confidence
bounds or a completed qualification; all three exceeded their then-current
1/2-ms budgets.

The current code is not qualified for rollout. Retain the passing Windows,
debugger, packaged-runtime, capacity and recording checks, the failed/aborted
campaigns, and the completed diagnostic pairs. Do not restart the hours-long
matrix simply to obtain more evidence for an already known failure.

The next useful work is a targeted recorded cross-project profile and a small,
measured handoff change that preserves memory reservation, immutable capture
data, acknowledged custody, fresh access checks and cancellation settlement.
Compare that exact case with the direct runtime first. Only after it meets the
agreed budget should the full workload smoke checks and frozen statistical
campaign run again. The earlier 100-recorded-requests/second drop finding and
single Windows CIM discovery error remain separate unresolved observations.

The subsequent user-approved 3-ms ceiling changes the next step to checking the
restored runtime's borderline cases. It does not restore the rejected batching
experiment or justify additional optimization before measuring the current code.

## Targeted child-recording commit

The credit-channel profile measured four synchronous memory-credit exchanges
per recorded cross-project run, about 0.3 ms in total in that diagnostic. Credit
accounting and its limits were therefore left unchanged. A provisional change
combined turn release and encoded-child submission into one parent operation.
It removed one acknowledgement round trip and passed 28 focused service/worker
tests, including failure cleanup and persistence/turn lifetime checks.

The short, unprofiled comparison still added 2.560 ms median, 2.872 ms p95 and
2.827 ms p99 against the direct runtime (1,000 requests per driver, 20 requests
per second, 32 configured workers, two CPUs and 4 GiB without swap). All requests
and expected recordings passed. The earlier corrected-client pair measured
+2.608/+3.079/+2.671 ms; these separate samples do not establish a useful latency
improvement. In the instrumented comparisons the worker's median foreground
duration changed from 3.662 to 3.625 ms, again a small difference.

The provisional code and its extra tests were removed: that result did not
justify additional handoff state. At that checkpoint the serving protocol
returned to version 2 with the existing safety checks intact. The later
parent-owned metadata handoff above uses version 3 and needs independent
qualification. The earlier experiment's source, tests and
raw receipts are preserved under `handoff-tuning/rejected-batched-commit/`,
`handoff-commit-after/` and `handoff-short-unprofiled/` in the Git-ignored evidence
directory. The experiments used hashed runtime overlays on the prior image,
not a newly qualified release image. All 26 restored service/worker checks
passed, and the three affected compiled runtime files match the prior image
byte-for-byte. No broad campaign or rollout followed.

Do not promote this source on the strength of behavior checks alone.
