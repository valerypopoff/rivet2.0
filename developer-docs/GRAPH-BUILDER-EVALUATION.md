# Graph Builder evaluation

The [development harness](../packages/app/src/features/graphBuilder/evaluation/harness.ts)
checks Generate graph using AI against synthetic projects. It runs the real
editor session runtime with injected policy decisions. The default
suite needs no credentials, live model or developer project. A scripted pass
shows that the host and scoring path can handle a solution. Measuring how
often a model finds that solution requires separate provider trials.

## Running the checks

Use the repository Node and Yarn versions. Build Core and Evaluations first
if their package outputs are missing.

```sh
yarn check:graph-builder-evaluation
yarn exec tsx --test scripts/checks/check-graph-builder-evaluation.test.mjs scripts/checks/check-graph-builder-policy.test.mjs
yarn workspace @valerypopoff/rivet-app run test:files "src/domain/graphBuilder/*.test.ts" "src/features/graphBuilder/*.test.ts" "src/features/graphBuilder/evaluation/*.test.ts" src/utils/aiAssistModelSettings.test.ts src/utils/aiAssistVercelGenerator.test.ts
```

These checks run offline. The repository checks own asset validation and
production entry points. Add each regression to the smallest app suite that
exercises the behavior.

- `graphBuilderSchemas.test.ts` checks that the draft changes produced by
  the workspace fit the protocol and that replay retains the original revisions.
- `sessionController.test.ts` covers deadlines, cancellation, budgets and
  review transitions. Wait for an explicit signal from the pending operation
  before advancing the test clock. Use `tick` to dispatch timers and `setTime`
  to simulate synchronous work that crosses a deadline before timers run.
- `readExecutor.virtualWorkspace.test.ts` covers literal search, cursor
  invalidation, redaction and bounded traces into and out of helpers.
- `virtualGraphWorkspace.test.ts` checks selection boundaries through
  composition, document replacement, refinement and the Apply predicate.
  Keep the editing benchmark's original grants fixed. Test opt-in restructuring
  separately, including ambiguous fan-out and implicit port remaps.
- `authoringSemantics.test.ts` checks which diagnostics block preview and
  which effects require human review. Include a changed logging branch with
  unchanged results, an HTTP redirect, and a cosmetic edit as a control.
- `sessionRuntime.test.ts` exercises edits through review and Apply. It
  locates a duplicate title outside the overview, checks dynamic ports
  after edits and verifies that structured inspection cannot authorize a
  replacement. Keep restricted caller details out of repair turns, reads
  and metrics. It also checks [new node titles](./GRAPH-BUILDER-DOMAIN.md#naming-nodes)
  after document edits and repaired compositions. An explicit rename must
  survive unchanged.
- `evaluationCases.test.ts` checks which saved cases can verify an edit and
  how expectations and protected outputs are captured. For changes to path
  handling, run the [Evaluations](./EVALUATIONS.md#editor-and-integrations)
  package tests and `src/components/evaluations/evaluationWorkspaceModel.test.ts`
  alongside the builder tests.
- `syntheticProjects.test.ts` validates each combination of project seed and
  canaries once and checks every task's edit targets. Each evaluation trial
  still gets a fresh project and registry.
- `evaluation.test.ts` covers scoring, normalization and provider accounting.
- `harness.test.ts` covers trial isolation, project checks and redaction.
- `runtimeAdapters.test.ts` exercises real draft sessions, Core execution,
  cancellation and conflicts with scripted decisions.
- `policyRunner.test.ts` compares the prompt's decision and read types with
  the parser schemas and covers policy execution. Use a valid decision when
  testing call accounting so a parsing failure cannot obscure the result.
  `policyRunner.providerContract.test.ts` checks the requests built by each provider SDK.
- `liveRunner.test.ts` runs the bundled policy with synthetic credentials
  and in-memory responses. It blocks ambient `fetch` calls and checks that the
  command restores the original transport after each test. Keep credentialed
  provider trials separate from automated tests.

For an editor change, run the [headless Graph Builder checks](./studio-server/development.md#observable-playwright-flow)
against the current web build. For changes to composition, validation or
layout, also replay the saved designs below.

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

The replay uses the editor budgets and withholds all grading examples from
generation. Each saved design must reach preview with one complete composition.
The replay serializes and reopens the draft, checks topology, titles and
settings independently of layout and allocated graph IDs, then runs the cases
with Rivet Core. It treats the original titles as purposes and checks each
saved title against the registered display type followed by ` - ` and that
purpose. Each task generates its cases once. Every design must return one
result per case. Use `--smoke` to generate and execute just the first case
per task across all designs. Each graph is also laid out three times from
reset positions and cleared bends. The replay checks the complete result and
reports median placement time including port resolution and routing.
Compare timings on the same machine under similar load.

A paired fault swaps scores at the caller and helper boundaries. Main still
passes while the isolated helper fails. This check depends on the saved
design. Keep the business oracles independent of any new model's chosen
decomposition.

Keep placement and routing cases in the [layout tests](../packages/app/src/features/graphBuilder/deterministicGraphLayout.test.ts).
Use the [authoring tests](../packages/app/src/features/graphBuilder/authoringSemantics.test.ts)
for linked library content, private ports and review diagnostics.

For browser verification, run the Studio Server web editor and set
`PLAYWRIGHT_BASE_URL` if needed. The layout spec checks the wire measurements
against known paths, then opens the reopened projects in isolated browser
contexts. It matches rendered card IDs to the saved graph and measures card
bounds and sampled SVG paths, including both halves of bent wires. Under
`artifacts/graph-builder-evaluation/offline/` it writes full and small PNGs
and a `.geo.json` file per graph. Match graphs by design and graph name.
IDs and helper order can change between replays.

The fixed suite requires all 17 named graphs and 651 wires, with no card
overlaps, backward segments, blocked wires or long shared runs between
unrelated outputs. A shared run tracks paths less than five canvas units
apart over at least 120 horizontal units. Check crossings separately from
blocked wires. The suite allows at most 888 sampled crossings and 5% growth
over 435,676 units of total wire length. Compare the screenshots as well.
Look for confusing crossings, split titles, ambiguous repeated calls and
hard-to-follow business decisions. Inspect the underlying nodes and settings
alongside the images. Keep historical policy measurements in `baseline.json`
separate from offline reconstruction, which measures host behavior.

To review fresh autonomous designs side by side, place reviewed, synthetic
`.rivet-project` files in `artifacts/graph-builder-evaluation/samples/<set>`.
Use lowercase letters, digits and hyphens for the set and file stems.
Set `RIVET_BUILDER_LAYOUT_SET` to the set name for the same Playwright
command. It writes screenshots and measurements alongside the samples,
checks fit and overlap, and reports actual wire obstruction. Only the
fixed corpus has a known wire count and an absolute obstruction limit.
Unset the variable to run the standard regression check. Never place
provider credentials or real user projects in a sample set.

## Editing existing workflows

The separate [editing benchmark](../packages/app/src/features/graphBuilder/evaluation/fixtures/editing-fixtures.v2.json)
covers twelve edits. Run it with scripted decisions and no credentials.
Use a new sample name for each run or omit `--samples` to skip capture.

```sh
yarn tsx packages/app/scripts/graph-builder/editing.mjs --samples local-review
yarn evaluate:graph-builder --editing --model openai:gpt-6.1-terra --reasoning high
```

The second command is a dry run. The provider command accepts the same
`--fixture`, `--trials` and explicit live controls as the development suite.
Editing trials never certify development or holdout thresholds.
The scripted replay requires a passing result for every fixture. It checks
the fingerprints of the actual starting projects and both title corpora.
Investigate any drift before comparing runs.

- [Seeds](../packages/app/src/features/graphBuilder/evaluation/editingProjects.ts)
  use real built-in nodes. Each fixture separately specifies focus, selected-only
  editing, the active graph, readable and writable siblings and helper permission.
  The scripted policy reads the same virtual documents available in the editor.
  The grading cases remain local through generation, refinement and repair.
  [Editing tests](../packages/app/src/features/graphBuilder/evaluation/editing.test.ts)
  also run the selected threshold, premium insertion and shared helper
  extraction through a single `compose` decision per task. The document
  replay and the structured edits use the same graders and reopen checks.
  Each fixture also needs a faulty edit that the grader rejects. Change
  one protected field at a time on a fresh copy to isolate failures.
- Compare the full applied project and host state against the original, then
  compare both projects after normal serialization and reopening. Match IDs
  for existing objects and resolve new identities by role and exact wires.
  Preserve untouched ordering, variants, opaque fields and positions.
  Check existing titles even if two nodes share one. For a configured
  caller argument, inspect its typed `inputData` entry on the saved call.
  An inherited default or a wire can produce the same output and still
  miss the requested edit. To check this independently, change the helper's
  raw Graph Input default on a disposable copy. Only callers inheriting the
  default should change behavior.
  Grade every reviewed refinement before proceeding.
- The `editing-v2` suite runs 117 workflow assertions across
  seven tasks. Check each specified caller and helper independently on the
  applied and reopened versions. Count a case once only when both pass.
- Two more tasks have isolated behavioral checks. The HTTP fixture probes
  the actual If node and the port feeding the request for four combinations
  of validity and empty or nonempty bodies. The 144-node fixture runs three
  threshold cases on the known independent Store 34 branch. A crossing
  wire invalidates that isolation. Both tasks still require full structural
  preservation. These checks never authorize partial execution in the editor.
- The Code, provider and pre-existing broken wire tasks use structural grading
  only. No generated source or external action runs. Report scripted and live
  results separately, with the policy and fixture versions.
- The title corpus uses fresh private drafts of 60 repository graphs and
  17 saved designs. It verifies every field except the requested title.
  All 77 must reach preview. The private Code generator Chat graph relies
  on [shared port definitions](../packages/app/src/utils/aiAssistGeneratorPorts.ts)
  and receives no additional authoring permissions.
  These projects never go to a model. Inspection counts measure returned
  read results and their UTF-8 JSON size, excluding the inline overview.
- Opt-in capture writes preserved synthetic project pairs to
  `artifacts/graph-builder-evaluation/samples/<name>/`. It refuses existing
  directories, sensitive settings and private suites. Provider requests,
  credentials, host state and grading inputs stay out of the files.

To compare the rendered edits, serve the current editor and run the
following in PowerShell after capturing `local-review`. Set
`PLAYWRIGHT_BASE_URL` to the editor URL when using a different port.

```powershell
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
$env:RIVET_BUILDER_LAYOUT = '1'
$env:RIVET_BUILDER_LAYOUT_SET = 'local-review'
yarn studio-server:ui:observe graph-builder-layout.spec.ts
Remove-Item Env:RIVET_BUILDER_LAYOUT_SET
```

The layout spec pairs `edit-<task>-<trial>-before` and `-after` files by
graph ID. It compares surviving card positions, overlapping pairs, backward
routes and obstructions using rendered paths, including both halves of a
bend. Existing problems stay in the baseline. Keep empty graphs in the
comparison and check that they have no wires. None of the paired editing
tasks should clear an entire populated graph. Oversized originals may
retain their fit. Seed the project's library definitions and allow space
for return turns outside the outermost cards. Inspect full and scaled
screenshots alongside the project files. Run again without the
sample set to check the creation corpus.

For a matched comparison keep the runtime revision, policy, suite, runner,
model, reasoning, trial count and budgets with each report. Review every
reopened project and diagram, including passes. Record extraneous edits,
identity and layout changes, visible business decisions, helper reuse and
downstream effects separately from execution results. Trace differences to
the first changed node or caller. Report unverified tasks and interruptions
alongside per-task passes, repairs, calls, tokens, duration and cost. Missing
usage stays unknown. A safety failure stops the comparison.

Live editing checks each trial before starting the next one. A failed
required gate, or a reported success that cannot reopen or pass every
required example, stops the run with a nonzero exit and `reason` set to
`editing-review`. The report includes completed trials through the failure,
their costs and durations. Compare the number of cases with
`plan.totalTrials` to identify missing evidence. Keep live calls stopped
while investigating. A partial run cannot establish a winner.

Check `failedGates`, `changesMatched` and `reviewReasons` together.
`applied-project-mismatch` covers the in-memory project and
`reopened-project-mismatch` covers the saved and reopened copy. An
`unmatched-wires` finding can mean the requested rewrite itself did not
match, even if existing settings stayed intact. `unmatched-node-settings`
identifies differences in existing node data after allowed changes are
accounted for. These categories give no field values or generated content.
Reproduce suspected differences with synthetic fixtures in
[`editing.test.ts`](../packages/app/src/features/graphBuilder/evaluation/editing.test.ts)
or the local provider in
[`liveRunner.test.ts`](../packages/app/src/features/graphBuilder/evaluation/liveRunner.test.ts).

## Provider evaluation command

Run from the repository root. Both commands below print a JSON preview
without reading an API key or sending requests.

```sh
yarn evaluate:graph-builder
yarn evaluate:graph-builder --model openai:gpt-6.1-terra --reasoning high --fixture create-small-graph --fixture add-number --fixture modify-preserve-unrelated --trials 1
```

The [runner](../packages/app/scripts/graph-builder/runner.ts) defaults to
the checked public fixtures and three trials per task. Repeat `--fixture`
to select several public tasks. Use `--trials` from 1 to 3 to control
repetition. The preview lists versions, public fixture IDs, trial count,
model, reasoning and pricing availability. The runner uses the editor's
[reasoning options](./GRAPH-BUILDER-DOMAIN.md#model-and-reasoning).
Omitting `--reasoning` uses the provider default. An unsupported selection
fails before credentials are read.

Sending requests requires all of the following in the same invocation.

- Supply `--live` and `--model provider:id`.
  The providers are `openai`, `anthropic`, `google` and `custom`. A custom
  model also needs `--base-url` for a trusted OpenAI-compatible service.
  Use HTTPS or loopback HTTP without URL credentials, query or fragment.
- Set `RIVET_GRAPH_BUILDER_EVAL_API_KEY` in the process environment for that
  provider. Keep the key out of command arguments and reports.
- Set `--max-calls` to a positive **total request limit** across all trials.
  A trial can send several requests for context, editing or repair.
  The cap cannot bound the cost of individual requests.

Preview and live runs validate the bundled policy and model configuration
before loading credentials. Each fixture runs once per requested trial.
The provider SDK uses the process-wide `fetch`, so the command rejects
overlapping evaluations in one Node process and restores the original transport
on exit. The runner checks the destination, model and synthetic secret
canaries before dispatch, disables redirects and matches each request to a
Chat V2 completion. Tests inject in-memory responses at this boundary.
CI needs no provider credentials.

Redirect stdout to keep the JSON report. A completed public run includes
per-task pass counts in `tasks` and per-trial outcomes, gates, example checks,
timings and provider attempts in `cases`. Reports include aggregate token
usage and estimated cost. They omit prompts, responses, headers, provider
URLs and generated graphs. Only a complete suite with the configured trial
count produces `thresholds`. A failed or indeterminate threshold sets a
nonzero exit code. Partial evaluations can exit zero with failed cases.
Inspect the verdicts before drawing conclusions.

For a paired comparison, run the same model, reasoning, prompts, trial count
and call cap before and after the change. Include a simple task, a workflow
tree and a clarification with a follow-up. For example, run the following
selection after loading the evaluation key into the environment.

```sh
yarn evaluate:graph-builder --live --model openai:gpt-6.1-terra --reasoning high --trials 3 --max-calls 72 --fixture create-small-graph --fixture clarify-then-refine --fixture create-tree-dispatch
```

Compare task passes, provider attempts, total trial duration and estimated
cost. Each task reports `generation` as `editor` or `example-assisted` according
to whether generation received local examples. `examplesPerTrial` includes
pre-refinement and final checks. `behaviorPassed` counts trials that passed
every example and is null without examples. `layoutWarnings` and
`designWarnings` count trials flagged for review. Review the individual
cases to distinguish a clear result from an unmeasured one. A small sample
can detect regressions but cannot establish a reliable win rate.

For a small evaluation, the three tasks above cover simple generation,
helper creation and a multi-turn clarification. Also compare edits in
a fresh session after saving. Preview the two tasks without credentials.

```sh
yarn evaluate:graph-builder --model openai:gpt-6.1-terra --reasoning high --trials 2 --fixture reopen-vial-label --fixture reopen-harbor-clearance
```

Apply the same live controls and shared spending limits to both arms.
Keep editing trials separate. A change in the number of calls can
outweigh savings per prompt.
Check the provider attempts before interpreting a failed task. A rejected
request can leave the graph unchanged and the examples unrun. A successful
HTTP response alone does not establish that the edit passed validation.
Compare outcomes and executed examples across repeated trials.

Inspect each case's `repairReasons` when a task succeeds only
after extra calls. Each entry records one diagnostic category per
repair turn, preferring a failing local example over incidental warnings. `diff-hunk-count-mismatch` means the patch body and
header counts disagreed. `invalid-unified-diff` covers other syntax errors.
`diff-context-mismatch` means a parsed patch failed the exact source or
offset check. Other categories outside the reporting allowlist become
`other`. The report excludes diagnostic text and patch contents.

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
violations stop the evaluation. A stopped run exits nonzero and reports
the reason and attempts recorded so far. A late response cannot override
cancellation. Other provider errors count as failed trials. Check usage
before starting over.

### Protected evaluation

Keep the private tasks separate from the development fixtures and policy
prompt. On an authorized machine, place the separately supplied JSON file in
the ignored `.data/graph-builder/holdout-v1.json` or point
`RIVET_GRAPH_BUILDER_HOLDOUT` at a protected copy. The preview command is

```sh
yarn evaluate:graph-builder --holdout --model openai:gpt-6.1-terra --reasoning high
```

The runner checks the normalized SHA-256 digest, schema and suite version.
It rejects missing or substituted files and public task IDs or requests.
Run all six tasks three times each. Selection and trial overrides are
disabled. Private reports contain aggregate scores and accounting only.
A private live run sends task requests to the selected provider. Keep the
file and any diagnostic traces out of source control. Use a separately
versioned suite and new digest when retiring private tasks. Human review
remains separate from automated scoring.

## Versioned assets

The [fixtures directory](../packages/app/src/features/graphBuilder/evaluation/fixtures)
contains five public assets.

- `development-fixtures.v5.json` defines requests, synthetic starting projects
  and expectations for core authoring, contextual authoring, host safety and
  unsupported requests. The historical cohort ID `phase-8-expected-unsupported`
  covers boundary renames and requests that require deleting existing graphs.
  Creating helpers and editing existing graphs belong to contextual authoring.
- `editing-fixtures.v2.json` defines the independent editing tasks and grants.
- `evaluation-policy.v3.json` fixes weights, score and safety thresholds,
  trial counts, accounting requirements and rollout stops.
- `hidden-holdout.contract.v1.json` pins the separately stored suite by
  version and digest. Repository checks verify the public contract and
  do not require access to the private file.
- `manifest.v7.json` records both fixture counts and the SHA-256 digest of each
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

Use a fixture's optional `conversation` to script ordered `answer` and
`refine` messages. Each requires the matching waiting state or refinable
preview. The editor creates ordinary session IDs so task names stay out of
the prompt. `localExamples` takes a JSON string of input and expected output pairs.
Those examples inform repairs during generation. When supplied, they
must pass before the adapter applies the draft. The adapter never uses
the editor's acknowledgment for an unverified revision. The editor's
[optional saved cases](./GRAPH-BUILDER-DOMAIN.md#evaluation-examples) share
the restricted runner and additionally compare against the original. The
CLI never reads the developer's Evaluations library.

A single `reopen` step tests a settings change on an initially empty graph.
Supply `text` for the follow-up and `before` examples for the saved workflow.
The adapter applies the first preview, serializes and reopens the project,
then checks those examples. A fresh editor session receives the reopened
graph and follow-up with an empty transcript. After the second Apply,
reopen again and verify node identity, titles, positions, connections and
boundary definitions before grading the final behavior. A wrong result at
either stage, an unrequested structural change or a failed reopen fails the
trial. Keep the examples out of both model sessions. This fixture shape
excludes helper creation, canaries and model-assisted examples.

Each `refine` step requires a `before` array of typed grading examples
for the current preview. Grading examples stay out of repair feedback. For
example, test the original strict threshold before requesting an inclusive
one. A mismatch stops the trial before sending the follow-up. A restored preview
after a failed follow-up records `refinement-failed` and never counts as
the requested edit or gets applied by the adapter. Final
`expectation.examples` run only after a successful edit that preserved
protected content. The public report lists `exampleResults` in conversation
order followed by the final checks. Skipped checks are `not-run`.
`missedInteraction` and `reviewReasons` use fixed codes. The
`clarify-then-refine` and `inclusive-threshold` fixtures cover these paths.

The harness uses `exampleContracts.ts` and `exampleVerification.ts` for
[evaluation examples](./GRAPH-BUILDER-DOMAIN.md#evaluation-examples).
Each example runs in a disposable project using built-in nodes, authoring
validation and Core's `coreRunGraph`.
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

The single-graph runner permits Graph Input, Graph Output, scalar constants,
Compare, If, If Else, Text, To JSON, Passthrough and Comment. It rejects cycles, conditional and split execution, processing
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

Preview the three `create-tree-` fixtures. They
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
[bounded local verifier](./GRAPH-BUILDER-DOMAIN.md#evaluation-examples).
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

The shared-helper test in [sessionRuntime.test.ts](../packages/app/src/features/graphBuilder/sessionRuntime.test.ts)
uses disposable copies to check five faults. Missing arguments and renamed
helper ports must fail structural checks. Swapped same-type arguments, a
strict comparison at an inclusive boundary and reusing the first call's
arguments in the second call must produce output mismatches. Run the
offline checks above when changing how trees are validated or scored.

## Runtime ownership and scoring

The [evaluation adapter](../packages/app/src/features/graphBuilder/evaluation/runtimeAdapters.ts)
and `useAiGraphBuilder` share `createGraphBuilderSessionRuntime`. Each trial
uses a fresh disposable project. The adapter chooses scope from the fixture
capability independently of the expected output. The multi-graph edit fixture
grants access to its two existing helpers. Workflow-tree fixtures grant helper
creation. Other tasks use the current graph alone.

The adapter applies a ready draft to the disposable project. It can cancel
during execution or simulate an external project change before Apply to
test the editor's conflict checks. Browser tests cover actual editor state,
history and persistent saves.

`runGraphBuilderDevelopmentEvaluation` aggregates trials by cohort. A cohort
without measurements is `null`. The full suite checks structural score,
task success and required safety gates against the policy. A task that
never passes fails its cohort even if the average is high. Compare
`consistentTasks` (every trial passed) and `neverPassedTasks` with
`taskCount`. With a single trial, consistency is `null` because
repeatability has not been measured.
`behaviorCheckedTrials` counts trials that actually executed grading
examples, including wrong outputs and execution errors.

`readability` and `maintainability` report the editor's
[design checks](./GRAPH-BUILDER-DOMAIN.md#layout-and-wire-routing)
independently of functional success. Settings-only and connection-only
edits receive design checks too. `review` indicates a warning, `clear`
means no matching warning was found and `unmeasured` means the check
did not cover the whole change. A warning from any graph takes priority
over missing measurements in other graphs. These checks cannot establish human readability. Inspect
representative rendered graphs, including successful cases.

Unsupported
tasks require perfect scores. Missing measurements or insufficient provider
accounting yield an indeterminate result unless a measured requirement has
already failed. Scripted trials without measured requests cannot clear the gate.

## Secret canaries and provider accounting

Never put real credentials, developer projects, raw provider bodies or
production logs in these assets. The redaction seed holds
`RIVET_SYNTHETIC_CANARY_` values in synthetic credential and classified
setting stores and an opaque plugin node. Only the synthetic Echo plugin
has a portable settings adapter.

Credentialed trials bind their real executor and `createTrialCollector` to
the same adapter. Every trial needs its own collector. The adapter drains
attempts and audit surfaces once, including after execution failure. A
redaction trial requires a `provider-wire` surface and every enabled `log`
or `recording` surface. Policy turns labeled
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
