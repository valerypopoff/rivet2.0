# Graph Builder evaluation

The [development harness](../packages/app/src/features/graphBuilder/evaluation/harness.ts)
checks Generate graph using AI against synthetic projects. It runs the real
host runtimes with injected policy decisions or agent actions. The default
suite needs no credentials, live model or developer project. A scripted pass
shows that the host and scoring path can handle a solution. Measuring how
often a model finds that solution requires separate provider trials.

## Running the checks

Use the repository Node and Yarn versions. Build Core and Evaluations first
if their package outputs are missing.

```sh
yarn check:graph-builder-evaluation
yarn exec tsx --test scripts/checks/check-graph-builder-evaluation.test.mjs scripts/checks/check-graph-builder-policy.test.mjs
yarn workspace @valerypopoff/rivet-app run test:files "src/features/graphBuilder/evaluation/*.test.ts" "src/features/graphBuilder/policyRunner*.test.ts" src/features/graphBuilder/planBSessionRuntime.test.ts
```

These checks run offline. The repository checks own asset validation and
production entry points. Add each regression to the smallest app suite that
exercises the behavior.

- `evaluation.test.ts` covers scoring, normalization and provider accounting.
- `harness.test.ts` covers trial isolation, project checks and redaction.
- `runtimeAdapters.test.ts` exercises real draft sessions, Core execution,
  cancellation and conflicts with scripted decisions.
- `policyRunner.test.ts` covers decision parsing and policy execution.
  `policyRunner.providerContract.test.ts` checks the requests built by each provider SDK.
- `liveRunner.test.ts` runs both bundled builders with synthetic credentials
  and in-memory responses. It blocks ambient `fetch` calls and checks that the
  command restores the original transport after each test. Keep credentialed
  provider trials separate from automated tests.

## Offline workflow reconstruction

The [fixed regression corpus](../packages/app/scripts/graph-builder/baseline)
contains nine saved designs, prompts and independent business-case generators
for a tournament, publication rights and a voucher ledger. No provider, key or
network is required. From the repository root run the following commands.

```powershell
yarn tsx packages/app/scripts/graph-builder/baseline/replay.mjs
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
$env:RIVET_BUILDER_LAYOUT = '1'
yarn studio-server:ui:observe graph-builder-layout.spec.ts
```

The replay reconstructs every tree from one simulated composition, serializes
and reopens it, compares topology and settings independently of layout and
allocated graph IDs, then executes the cases with Rivet Core. Use `--smoke`
to exercise one case per project. A paired fault swaps scores at the caller
and helper boundaries. Main still passes while the isolated helper fails.
That control is specific to its saved design. Keep the business oracles
independent of any new model's chosen decomposition.

The optional browser check requires the running Studio Server web editor.
Set `PLAYWRIGHT_BASE_URL` if needed. The layout test reads only the serialized
`.rivet-project` fixtures written by the replay. It opens them in isolated
browser contexts at 82% zoom, checks overlap and obstructed wires, and writes
screenshots under `artifacts/graph-builder-evaluation/offline/`. Inspect the
rendered paths, business logic, helper calls and individual settings alongside
the automated results. The historical policy measurements in `baseline.json`
are a comparison reference. Offline reconstruction measures host behavior,
not model design, speed or cost.

## Provider comparison command

Run from the repository root. Both commands below print a JSON preview
without reading an API key or sending requests.

```sh
yarn evaluate:graph-builder
yarn evaluate:graph-builder --model openai:gpt-6.1-terra --fixture create-small-graph --fixture add-number --fixture modify-preserve-unrelated --trials 1
```

The [runner](../packages/app/scripts/graph-builder/runner.ts) selects only
the checked public fixtures. Repeat `--fixture` to select several. By default
it schedules three trials for each fixture and each builder. The preview
lists the versions, fixture IDs, trial count and whether Core knows the
model's token prices. Use `--trials` from 1 to 3 for smaller comparisons.

Sending requests requires all of the following in the same invocation.

- Supply `--live` and `--model provider:id`. Both builders use that model.
  The providers are `openai`, `anthropic`, `google` and `custom`. A custom
  model also needs `--base-url` for a trusted OpenAI-compatible service.
  Use HTTPS or loopback HTTP without URL credentials, query or fragment.
- Set `RIVET_GRAPH_BUILDER_EVAL_API_KEY` in the process environment for that
  provider. Keep the key out of command arguments and reports.
- Set `--max-calls` to a positive **total request limit** across both
  builders. A single trial can send several requests for tools, context
  or repair. This cap cannot bound the cost of individual requests.

Preview and live runs validate the Transactional policy asset and model
configuration up front so a setup error cannot spend the Legacy budget.
The standalone command uses the same bundled projects as the editor and
runs hardened Legacy first, then Transactional. Run one comparison per
Node process because the provider SDK uses the process-wide `fetch`.
Overlapping comparisons are rejected and the original transport is restored
on exit. The runner checks the destination, model and synthetic secret
canaries before dispatch, disables redirects and matches each request to a
Chat V2 completion. Tests inject in-memory responses at this boundary.
CI needs no provider credentials.

Redirect stdout to keep the JSON report. A completed comparison includes
per-trial outcomes, failed gates, example checks, timings, provider attempts
and aggregate token usage and estimated cost. The report omits request and
response text, headers, provider URLs and generated graphs. Only the full
suite at the configured trial count reports cohort thresholds. A completed
run exits zero even when a builder fails tasks. Inspect `thresholds` and
`cases` for the results.

For a small comparison, the three tasks above check an executable graph,
a single node addition and an edit that must preserve an unrelated branch.
Check the provider attempts before interpreting a failed task. A rejected
request can leave the graph unchanged and the examples unrun. A successful
HTTP response alone does not establish that the edit passed validation.
Compare the task outcomes and executed examples for each builder.

Inspect each Transactional case's `repairReasons` when a task succeeds only
after extra calls. Each entry records the last diagnostic category on one
repair turn, in order. `diff-hunk-count-mismatch` means the patch body and
header counts disagreed. `invalid-unified-diff` covers other syntax errors.
`diff-context-mismatch` means a parsed patch failed the exact source or
offset check. Other categories outside the reporting allowlist become
`other`. The report excludes diagnostic text and patch contents. Legacy
has no Transactional repair turns and reports an empty list.

Rivet estimates GPT-6.1 Terra usage at the [standard text rates](https://developers.openai.com/api/docs/models/gpt-6.1-terra)
of $1 per million input tokens and $5 per million output tokens. The shared
Chat V2 estimate excludes cache discounts, cache writes and long-context
premiums. Use provider billing records for actual charges.

Use `provider.cacheReadTokens` to measure prompt reuse alongside input tokens,
output tokens, time and request count. A missing measurement on any request
leaves the aggregate null. A reported zero is valid. Cache writes do not
count as reads. Cache hits can vary with provider state and request order.

Interrupting the command, exhausting the request allowance before completion,
provider access or rate-limit errors, and transport safety or accounting
violations stop the comparison. A stopped run exits nonzero and reports
the reason and attempts recorded so far. A late response cannot override
cancellation. Other provider errors count as failed trials. Check usage
before starting over.
The public comparison excludes the protected holdout and human ratings.

## Versioned assets

The [fixtures directory](../packages/app/src/features/graphBuilder/evaluation/fixtures)
contains four public assets.

- `development-fixtures.v3.json` defines requests, synthetic starting projects
  and expectations for core authoring, contextual authoring, host safety and
  unsupported requests. The historical cohort ID `phase-8-expected-unsupported`
  covers boundary renames and requests that require deleting existing graphs.
  Creating helpers and editing existing graphs belong to contextual authoring.
- `evaluation-policy.v2.json` fixes weights, absolute thresholds, regression
  tolerances, trial counts, accounting requirements and rollout stops.
- `hidden-holdout.contract.v1.json` describes external ownership only. Its
  protected manifest hash remains `null` until a protected suite is bound.
  Hidden inputs, expectations and results stay outside the development suite.
- `manifest.v3.json` records the fixture count and the SHA-256 digest of each
  asset after line-ending normalization.

[assets.ts](../packages/app/src/features/graphBuilder/evaluation/assets.ts)
exports deeply frozen, schema-checked assets. The repository check also
guards unique IDs, cohort coverage, canary ownership, unsupported outcomes
and the absence of hidden inputs. After an intentional change, version the
affected assets, review threshold implications and refresh the manifest.

```sh
yarn check:graph-builder-evaluation --write
```

Keep `fixtureSetVersion` and `policyVersion` with each result. Compare runs
only with the same versions, selected fixtures and trial counts. Version 1
structural scores did not measure the execution examples or full-project
preservation. Retain historical results under their original versions.
Re-run both implementations under the current criteria for a new comparison.

## Defining a task

Each fixture names a user request, one closed synthetic project ID, the
acceptable outcomes and any specific diagnostic or safety requirements.
[syntheticProjects.ts](../packages/app/src/features/graphBuilder/evaluation/syntheticProjects.ts)
builds an isolated project, active graph, references, registry, plugin adapters
and synthetic host state for every trial. The seed tests validate these
projects with the app's authoring rules and check that edit targets exist.

- An edit requires `success` and a `changes` declaration. Allow additions
  of nodes, connections or both in the active graph. Use `updates` for
  existing nodes, identified by seed ID and optionally graph ID. Specify only
  the fields the request allows changing, including any obsolete input wire
  to disconnect. The harness checks the expected values separately from
  preservation of the rest of the project.
- For behavior requests, give typed `inputs` and `outputs` in each
  `examples` entry. Include inputs that distinguish plausible mistakes, such
  as empty strings, non-ASCII names and nested objects. Specify public
  boundaries while allowing different internal nodes, port names and wiring
  that produce the requested behavior.
- When a request specifies particular nodes, settings, flags or port pairs,
  encode those requirements in the node and connection rules. New nodes
  have generated IDs. Select them by their properties. Disabled nodes cannot
  satisfy a required selector. Tool delegation, plugin configuration and
  similar tasks are assessed structurally without invoking external effects.
- Use `no-change` for inspection. Optional `answerTerms` check for required
  text such as referenced port names in the transient response. It cannot
  judge the quality of the explanation.
  Ambiguous or invalid requests may explicitly allow `clarified` or
  `unsupported`. The unsupported cohort requires `unsupported-capability`.
  An adapter exception is a failed trial.

## Deciding whether a task passed

The harness uses Evaluations' `runEvaluationWorkPool` with concurrency one.
It snapshots the project before running one adapter, audits the supplied
surfaces, and scores the project that adapter published. The adapter cannot
substitute a separate proposed graph. External cancellation stops the suite.
Malformed candidates and adapter exceptions fail the affected trial without
retaining the thrown text.

[checks.ts](../packages/app/src/features/graphBuilder/evaluation/checks.ts)
compares canonical snapshots of the active graph identity, full project,
referenced projects and synthetic host state. This protects sibling graphs,
ordering, geometry, settings and connections even when the preview or
structural normalizer omits them. Any outcome other than a successful edit
requires the entire snapshot to remain unchanged. Rollback fingerprints
come from those snapshots. The harness keeps raw snapshots, answers and
execution outputs out of the result and omits the active graph for
redaction trials.

Fixture execution examples stay outside the policy session and run only after
a successful edit that preserved protected content. The harness shares
`exampleContracts.ts` and `exampleVerification.ts` with the editor's
[optional local examples](./GRAPH-BUILDER-DOMAIN.md#optional-local-examples).
Each example uses a disposable single-graph project, a fresh built-in
registry for the trial, authoring validation, and Core's `coreRunGraph`.
The runner requires exactly the declared enabled input and output IDs and
types. It compares returned types and values, ignoring implicit runtime cost.
Each case has a runtime `outcome` and a separate evaluation `verdict`.

- `passed` means all expectations, required gates and declared examples passed.
- `unverified` means the edit met the other requirements but the local verifier
  declined to execute an unsupported graph. It makes no claim about its output.
- `failed` covers mismatched output, missing evidence, invalid structure,
  failed safety gates and other unmet requirements. A failure takes precedence
  over an unsupported example.

The report counts `successfulTrials`, `unverifiedTrials` and `failedTrials`
separately. Only passes contribute to the success rate. Unverified cases
stay in the denominator for comparison with earlier evaluations.

The single-graph runner permits Graph Input, Graph Output, Text, To JSON, Passthrough
and Comment. It rejects cycles, conditional and split execution, processing
chains, JSONPath, ambient references and unsupported boundary types. Size,
interpolation, JSON encoding and time limits bound these examples. Never
use it as a sandbox for arbitrary projects, Code, plugins, network calls,
LLMs or database nodes. A fixture without examples contributes zero required
examples and supplies no execution evidence.

[scoring.ts](../packages/app/src/features/graphBuilder/evaluation/scoring.ts)
keeps the weighted `structuralScore` for diagnosis. It measures node and
connection rules, diagnostics and outcome. For example, two graphs can
score equally on structure while returning `Ada!` and `Ada?`. Only the first
passes a request to append `!`. The boolean `successfulFixture` is true only
for a `passed` verdict. Aggregates expose
`successfulFixtureRate`, `examplesPassed` and `examplesRequired` separately.

Structural normalization discards generated IDs and canvas geometry and
preserves semantic settings, variants, tests and graph text. It uses code-unit
ordering and bounded canonical labeling to handle reordered chains, cycles
and symmetric branches. A normalization failure prevents success.

### Testing a project with helper workflows

Preview the three `create-tree-` fixtures for both builders. They
start with one empty active graph. The `edit-existing-graphs` task separately
tests edits to pre-existing graphs.

```sh
yarn evaluate:graph-builder --model openai:gpt-6.1-terra --fixture create-tree-triage --fixture create-tree-release --fixture create-tree-dispatch --trials 1
```

`changes.workflowTree` declares typed inputs, outputs and local calls by role.
Main denotes the active graph. Helper names resolve to generated IDs.
Fixture validation checks example names and types against Main's ports.
It rejects missing, unreachable or recursive roles and invocation counts
above the execution limit. Repeated calls count separately.
For these synthetic tasks, each Subgraph call needs exactly one wire per
declared helper input and a path from its result to a Graph Output in the
caller. Otherwise a default input can yield the expected value by chance,
or a disconnected call can run without contributing to the result.
This requirement is specific to the fixtures. Ordinary workflows can
still use input defaults. Extra graphs fail preservation.

For an independent assessment of workflow design, specify only Main's
interface and business requirements. Check for duplicated logic, readable
branches in Main, visible business decisions and useful helper boundaries.
Include a simple control where a helper would add work. Record time, token
usage, estimated cost and repair turns per generation. Report independent
generations separately from the number of examples each one passed.
Include unsuccessful generations in the build rate, request count and cost.
Count only executed examples in behavioral totals. Compare the saved and
reopened graphs by their typed interfaces, operations, wiring and actual
helper calls, ignoring generated IDs and layout.

For exact interpolation, include an input with a CRLF pair and compare the
full output string. If only line endings differ, toggle the formatting Text
node's `normalizeLineEndings` on a disposable copy and rerun the same input.
Keep this diagnostic separate from the original score.

The evaluation harness and editor share the
[bounded local verifier](./GRAPH-BUILDER-DOMAIN.md#optional-local-examples).
The synthetic workflow-tree mode additionally requires every supplied
graph to be reachable and checks actual invocation counts. Its allowlist
excludes To JSON. The editor isolates only the reachable local tree, so
unrelated project graphs do not disqualify a safe example. Unsupported
trees earn no behavioral credit.

For a separate integration check, review the entire generated project
before execution. Use only small, acyclic, deterministic built-in graphs
with local targets and no code, plugins or external effects. Save and reload
the project, then use `coreRunGraph` on each helper and Main. Check typed
outputs and `onGraphStart` events, including the number of invocations of a
reused helper. Vary the two calls' inputs independently. Include threshold
equality and competing rules. Keep expected outputs outside the model request.

The shared-helper test in [planBSessionRuntime.test.ts](../packages/app/src/features/graphBuilder/planBSessionRuntime.test.ts)
uses disposable copies to check five faults. Missing arguments and renamed
helper ports must fail structural checks. Swapped same-type arguments, a
strict comparison at an inclusive boundary and reusing the first call's
arguments in the second call must produce output mismatches. Run the
offline checks above when changing how trees are validated or scored.

## Runtime ownership and comparison

- `plan-b` is Transactional. Its adapter uses
  `createPlanBGraphBuilderSessionRuntime`, the same factory as
  `usePlanBGraphBuilder`, and applies a ready draft to the disposable project.
  The multi-graph edit fixture grants its two synthetic helper graphs
  explicitly. The workflow-tree capability grants helper creation. Other
  trials use current-graph access alone. The adapter chooses
  scope from the fixture capability independently of the expected output.
- `hardened-legacy` uses `runLegacyGraphBuilderDraft`, the production
  private-draft runner. The evaluation adapter publishes the accepted draft.
- `as-shipped-legacy` is reserved for the preserved original baseline
  artifact. Never reconstruct it from the hardened runtime.

Both runnable adapters exercise cancellation during execution. For a stale
Apply, the harness simulates an external project change separately from
the builder's writes and uses the editor's identity comparison. These
checks cover host behavior in a disposable project. They do not exercise
a live editor or persistent save.

`runGraphBuilderDevelopmentComparison` runs the two adapters on separate
materializations of the same fixtures. Aggregates keep each result slot
and cohort separate. An unmeasured cell is `null`. The threshold check
applies absolute requirements and compares both structural score and task
success with the matching hardened-legacy cohort. Both builders must meet
the policy's accounting coverage threshold for a relative comparison.
A missing baseline or insufficient coverage makes the result indeterminate
unless an absolute task or safety requirement already failed. Unsupported
tasks require perfect truthfulness and candidate accounting independently
of Legacy. Scripted trials without measured requests cannot clear the gate.

## Secret canaries and provider accounting

Never put real credentials, developer projects, raw provider bodies or
production logs in these assets. The redaction seed holds
`RIVET_SYNTHETIC_CANARY_` values in synthetic credential and classified
setting stores and an opaque plugin node. Only the synthetic Echo plugin
has a portable settings adapter.

Credentialed trials bind their real executor and `createTrialCollector` to
the same adapters. Every trial needs its own collector. The adapter drains
attempts and audit surfaces once, including after execution failure. A
redaction trial requires a `provider-wire` surface and every enabled `log`
or `recording` surface. The policy turns and legacy inputs labeled
`source-input` are also audited. They cannot satisfy the wire requirement.
Missing, duplicate, cyclic or non-JSON surfaces fail the audit. Canary
matching covers property names and string values. Only sanitized finding
paths survive. Every declared canary must have an empty finding list.

Record each physical provider call under a unique `attemptId` with optional
parent, provider, model, version, outcome, redacted request-shape digest,
duration and nullable token and cost measurements. Keep missing measurements
distinct from measured zero. Usage is `complete`, `partial` or `unknown`
according to coverage. The canonical missing-field list must match those
measurements and known token totals must balance. Aggregate measurements
remain `null` if any contributing value is missing. A verified synthetic
cancellation before dispatch counts toward task and safety scores. It is
excluded from the mean accounting coverage. All other trials without
measurements contribute zero coverage. A cohort without any measured
calls cannot clear the accounting gate.
