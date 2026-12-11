# Run the source checks once per Build Images run

Implemented locally on December 3, 2026 against develop `7cc6a69bf`. Hosted acceptance and elapsed-time measurement remain open. No workflow was dispatched for this change.

## Baseline and scope

GitHub reported the following jobs in [main Build Images 46970467960, attempt 1](https://github.com/valerypopoff/rivet2.0/actions/runs/46970467960). All five ran at `acec7e447a42`. Durations are job start to completion.

| Job | Duration | Treatment inside Build Images |
| --- | ---: | --- |
| [Outer source checks](https://github.com/valerypopoff/rivet2.0/actions/runs/46970467960/job/143783350750) | 2m20s | Keep |
| [Qualification-image source checks](https://github.com/valerypopoff/rivet2.0/actions/runs/46970467960/job/143783350828) | 1m54s | Remove duplicate |
| [Verification source checks](https://github.com/valerypopoff/rivet2.0/actions/runs/46970467960/job/143783431736) | 2m15s | Remove duplicate |
| [Image classifier](https://github.com/valerypopoff/rivet2.0/actions/runs/46970467960/job/143783349877) | 6s | Remove after replacing its two outputs |
| [Forced verification classifier](https://github.com/valerypopoff/rivet2.0/actions/runs/46970467960/job/143783350366) | 6s | Bypass only in Build Images, which always requests full verification |

The three copies used 6m29s. Removing the two nested copies accounts for 4m09s in this run, or 4m21s including both classifier jobs. These are gross runner-time figures. Jobs overlapped, and the outer check took 26 seconds longer than the publisher's copy. Sharing it could delay the publisher's start. Measure queueing and completion before claiming a faster release.

The independent [Build workflow](../../../.github/workflows/build.yml) keeps its own source prerequisite. Preserve coverage in the [source suite](../../../.github/workflows/studio-server-source-contracts.yml), early formatting, the immutable install, pinned native tools, timeouts and failure propagation. Leave the editor shard weights, staging capacity wait, cloud resources and production rollout alone.

## Implementation order

1. **Characterize entry points and checks before moving jobs.** Record the triggers, permissions, concurrency groups, job and artifact names, matrix sizes and required results from [Build Images](../../../.github/workflows/studio-server-images.yml), [Verify Studio Server](../../../.github/workflows/studio-server-verify.yml) and [Publish qualification images](../../../.github/workflows/studio-server-publish-qualification-images.yml). Record check-run names from a relevant PR and an image build. Preserve the standalone `verify` check and the HA evidence check named `managed-kubernetes-release-gate`. Public branch metadata exposed no required status names in this review, but the full classic protection settings were unavailable. Recheck required contexts before merging, including any individual lanes. If a required name would disappear, preserve it or stop before merging. Do not change branch protections to accommodate the refactor.

2. **Give verification one body and two guarded entry points.** Move the eight work jobs and their strict result check into a same-repository, `workflow_call`-only `studio-server-verification-jobs.yml`. This file always performs full verification when called. The compiled build still feeds the API, web, editor and deployment lanes. Host compatibility, repository contracts and deployment-command journeys can still start in parallel. Remove the internal changed-path conditions and keep every shard, artifact name, timeout, cleanup step and mandatory result. The body's final check must fail if any required work was skipped, cancelled, failed or missing.

   Keep the public verification workflow's triggers, `force` input, concurrency and changed-path classifier. For relevant changes it runs its own source checks and then calls the full verification body with a direct successful source prerequisite. Manual verification still forces full coverage. Keep the small top-level `verify` job so its public check name and successful no-work result on irrelevant changes remain stable. It accepts a successful irrelevant classification with source and verification skipped. A relevant classification requires success from both. Missing classifier output or a skipped relevant job fails. Keep critical-path reporting once per invocation. Count the additional small summary job on relevant standalone runs when evaluating net savings.

   Build Images calls the work body directly under its existing `verify-repository` ID, with `needs: source-contracts`. It cannot take the irrelevant-changes path. Keep verification read-only. Put the existing verification concurrency group and cancellation rule on the public wrapper and on the image build's verification call. The shared body must not acquire that group a second time. Use local `./.github/workflows/…` references so GitHub selects the caller's commit. [GitHub reusable workflow reference](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#calling-a-reusable-workflow).

3. **Share the publisher's steps while keeping its two entry points guarded.** Move the existing post-checkout steps into a local composite action at [publish-qualification-images](../../../deploy/studio-server/scripts/actions/publish-qualification-images/action.yml). Keep the public publisher's filename, manual and callable interfaces, main-only condition, optional `application_build_run_id` validation and `publish` job. It must run its own source checks. In Build Images, the existing main-only `qualification-actor` job depends directly on the outer source check and uses the same action. Both jobs perform the pinned checkout with persisted credentials disabled before invoking the action.

   Keep the 75-minute job limit, classic Docker image store, cache controls, archive verification, actor and janitor scans, immutable publication, sanitized failure evidence and run/attempt artifact names. Pass only the token already used for GitHub reads and registry login to the steps that need it. Keep publication serialized across both entry points with the existing repository concurrency group and cancellation setting. Acquire it once per invocation. Keep package write access in the publishing jobs and preserve the existing read-only limits on verification. The [tooling run validator](../../../deploy/studio-server/scripts/lib/release-tooling.mjs) must still recognize the existing standalone workflow and require a successful main run with matching identity.

4. **Remove the image classifier and rewire HA explicitly.** The classifier's script output is unused, but its job supplies the constant `require_kind: 'true'` and the derived early-HA flag. Remove the job and every reference to those outputs together. The service-image matrix, full verification and main-only tooling publication must all depend directly on the one outer source job and remain parallel after it succeeds. Keep the existing successful-source prerequisite on early HA preparation too. Use normal [GitHub job dependencies](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idneeds). Do not add a caller-supplied “source passed” flag, artifact lookup, cross-run cache or new runner just to return a boolean.

   - The two recovery scenarios, `lostAcknowledgement` and `leaseLoss`, are mandatory on every eligible image build. Preserve the current scan/manifest/build prerequisites and parallelism. Kind must not wait for actor publication or the full verification suite.
   - Early HA is enabled only for a manual dispatch with the typed `early_ha_preparation` input set to true. Push, tag, schedule and default manual runs take the gated upgrade path. Pass the same decision to the [HA result validator](../../../scripts/ci/ha-candidate-admission.mjs) as an explicit `'true'` or `'false'` for every trigger. A proven early upgrade suppresses the late upgrade. A valid deferral requires a proven late upgrade. A failed or cancelled early job cannot be treated as a deferral. Keep the recovery evidence in all cases.
   - Remove the unreachable promotion branch that accepts skipped Kind gates. The `always()` promotion job must directly require successful source checks, verification, service images, manifest, scans, smoke, recovery and HA evidence. Preserve existing optional provider/capacity/evaluation conditions and the observation-only prohibition. Keep the evidence assembler's explicit result checks when removing its dependency on the classifier. Do not add a new dependency between independently published artifacts.

5. **Update contracts at their actual owners in the same change.** Extend the parsed-YAML checks in [release-workflow-policy.mjs](../../../scripts/ci/release-workflow-policy.mjs) and [check-ci-workflows.mjs](../../../scripts/checks/check-ci-workflows.mjs). Check the actual call graph and direct dependencies for both public wrappers and the image path. Allow only the two reviewed in-repo call sites for each shared body. Verify no publisher or required lane can continue after a bad source result. Follow the extracted steps for the existing cache, scan, migration, browser and timeout checks. Keep the independent expectations in [verify-repo-structure.mjs](../../../deploy/studio-server/scripts/verify-repo-structure.mjs) and [proxy-image-contract.test.ts](../../../packages/studio-server-api/src/tests/proxy-image-contract.test.ts). The public workflow still owns its triggers. The work body now owns commands and shards.

   Test [changed-path classification](../../../scripts/ci/ci-change-policy.mjs) for both new paths. The publisher lives with the deployment scripts, which are already classified as tooling. The common GitHub actions directory also triggers native desktop releases. Keeping the publisher with deployment tooling avoids changing those release filters. Add only the exact new verification workflow to the tooling-only compatibility list. The image workflow itself retains its existing classification. Keep the release branches and triggers. Check the image push path filters against the actual Docker and autoscaler inputs, retain mandatory scan inputs and preserve the historical migration ledger. Run its checker and update the mapping only if ownership actually changes. Keep the public workflow paths used by release selection intact.

## Acceptance and rollout

| Case | Required outcome |
| --- | --- |
| Full main image build | One source suite, no classifier checkout, all three consumers gated. Immutable scan, manifest and publication evidence match the same release. |
| Staging branch, tag, scheduled or manual image build | One suite and full verification and Kind coverage. The tooling publisher remains main-only. Existing optional inputs retain their meanings. |
| Standalone verification | Relevant develop pushes/PRs, manual and forced calls run one local suite. A valid irrelevant classification still returns the existing successful summary without heavy work. Classification failure cannot do so. |
| Standalone tooling publication | Main runs its own source suite and validates any selected application build. A non-main invocation cannot publish. |
| Failure, cancellation, unexpected skip or missing result | The affected consumer cannot publish or promote. One deliberate optional skip cannot substitute for a mandatory source, verification or HA result. |

Use the existing [mutation tests](../../../scripts/ci/release-workflow-policy.test.mjs) to make the policy fail on a removed dependency, a reintroduced nested source call, an unchecked publishing call site, a permissive condition, a skipped-Kind promotion or a broken early/deferred HA branch. Exercise the verification summary's decision table with fixture results. A green parser alone cannot prove these behaviors.

During implementation, run the focused policy, HA, classification and release-tooling tests, then actionlint on the affected workflows with the repository's `-shellcheck= -pyflakes=` settings. Validate the composite action's steps and explicit shells through the caller and the repository contracts. Before handoff, run `yarn prettier:check`, `yarn node scripts/ci/verify-rollout-source.mjs`, `yarn studio-server:verify:repo-structure`, the migration-ledger check with its required Git history, the affected API proxy contract and documentation-link checks. The rollout source gate already runs the workflow and entry-point validators.

Use normal hosted runs for final evidence. Observe standalone verification on develop/PR, then a normal image build after the reviewed change reaches main. Confirm the job names, counts, successful mandatory results and artifact bindings using the exact run and attempt. Compare total active runner seconds, push-to-required-completion time including queueing, and when the image matrix, publisher and verification actually started. Keep reruns separate from first attempts and preserve the existing artifact recovery rules. A failed-job-only rerun must never borrow evidence from another run. Check standalone publication on its next authorized use. No throwaway images, staging qualification or production deployment are needed to test this refactor.

If a required check disappears, an unguarded path can publish, or hosted results contradict the dependency graph, stop before rollout and revert the workflow and policy changes together. Keep the independent formatting and shard improvements. Record measured results in [CI performance](../ci-performance.md) and leave any unobserved case explicitly open.

## Implementation and verification record

The [image build](../../../.github/workflows/studio-server-images.yml) calls the source job once. The verification body, candidate builds and main-only tooling publisher each depend on its success. The public verifier and publisher still run source checks when invoked independently. Timing is reported once per verification. Timing failures cannot change the release decision.

### Coverage and release selection

- Compared the eight verification lanes and ten post-checkout publication steps with the original workflows. The shared [verification body](../../../.github/workflows/studio-server-verification-jobs.yml) requires success from every lane. The policy checks reject candidate job settings that allow it to start after a failed source gate or allow its own failure to pass. Both settings were reproduced in workflow fixtures.
- Removed 27 repeated whole-file runs on the full Linux verification path. The deployment lane had repeated 25 suites from source or pinned-provider checks, the source job ran the runtime-control fixture twice, and Linux ran the staging actor suite twice. The CI deployment invocation now selects 34 files. Standalone Kubernetes verification retains coverage of all 61 original files. Both suites sampled early by test name still run in full after compilation. Windows retains its native and Linux-container actor checks. See [CI performance](../ci-performance.md).
- Checked push filters against the Docker recipes and the autoscaler bundle. Seven previously missed application inputs now select the image build. A janitor-only change selects Studio Server verification and can use standalone tooling publication. The [CI guide](../../BUILD-AND-CI.md#independent-rollout-tool-repairs) lists the affected paths.
- The release-selection fixture uses two committed trees. Changes to the application scanner, scan verifier, HA candidate admission or HA runner require a fresh successful application build. Existing receipts retain their application fingerprint. Fingerprints for develop `7cc6a69bf1ac` and the local main tracking revision `99be7487c29a` matched the prior implementation.

### Local verification

| Check | Result |
| --- | --- |
| Rollout source with Node 24.22.1 | 993 passed, 7 skipped |
| Pinned provider suites with kubectl 1.36.6 and Helm 3.22.1 | 190 passed, 2 skipped |
| Kubernetes verifier | 142 API contracts, 29 Linux housekeeping tests in Docker and 614 Windows deployment tests passed. One opt-in test skipped. Local and production Helm renders passed. |
| Verification result handling | The eight-lane Bash decision passed all 33 cases, including an empty, skipped, cancelled or failed result in every position with shell exit-on-error disabled. |
| Repository and packaging | All 26 proxy/image contracts, the actual autoscaler startup, migration ledger, actionlint, workflow policy, formatting, repository structure, test style and documentation links passed. |

The source and provider skips are platform-specific or optional fixture cases. The [shallow-checkout classifier fixture](../ci-performance.md#windows-shallow-checkout-fixture-november-30-2026) also passed on three fresh checkouts. No migration mapping or test timeout changed.

### Hosted checks still open

1. On the next relevant develop or PR run, confirm classification, one source suite and the public `verify` result. Earlier [relevant](https://github.com/valerypopoff/rivet2.0/actions/runs/38397296654) and [irrelevant](https://github.com/valerypopoff/rivet2.0/actions/runs/38397325661) PRs establish the prior public check name. Recheck effective branch protections before merging because the individual lanes now appear beneath `full-verification`.
2. On the next normal main image build, confirm one source suite, zero classifier jobs, mandatory HA evidence and publication receipts bound to the exact run and attempt. Check standalone tooling publication on its next approved use.
3. Record active runner time and elapsed time including queueing separately. Local results establish coverage. Hosted speedup remains unmeasured.
