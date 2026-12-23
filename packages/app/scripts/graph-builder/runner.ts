import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { deserializeProject, getChatV2SystemTokenPricing, resolveProcessSettings } from '@valerypopoff/rivet2-core';
import {
  resolveAiAssistModelSettings,
  type ResolvedAiAssistModelSettings,
} from '../../src/utils/aiAssistModelSettings.js';
import {
  createGraphBuilderPolicyRunner,
  GRAPH_BUILDER_POLICY_VERSION,
  validateGraphBuilderPolicySetup,
} from '../../src/features/graphBuilder/policyRunner.js';
import {
  checkedGraphBuilderDevelopmentFixtures as publicSuite,
  checkedGraphBuilderEditingFixtures as editingSuite,
  checkedGraphBuilderHiddenHoldoutContract as contract,
  parseGraphBuilderDevelopmentFixtureSet,
  checkedGraphBuilderEvaluationPolicy as policy,
  createGraphBuilderEvaluationAdapter,
  runGraphBuilderDevelopmentEvaluation,
  evaluateGraphBuilderCohortThreshold,
  selectGraphBuilderEvaluationFixtures,
  summarizeGraphBuilderProviderAttempts,
  type GraphBuilderDevelopmentEvaluationRun,
} from '../../src/features/graphBuilder/evaluation/index.js';
import { graphBuilderReasoningOptions } from '../../src/features/graphBuilder/modelSelection.js';
import { editingSampleWriter } from './editingSamples.js';
import { ProviderTrials } from './providerTrials.js';

export class EvaluationInputError extends Error {}

function positiveInteger(value: string, name: string) {
  const count = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(count))
    throw new EvaluationInputError(name + ' must be a positive integer.');
  return count;
}

function selectModel(model: string, baseURL?: string): ResolvedAiAssistModelSettings {
  const match = /^(openai|google|anthropic|custom):([a-zA-Z0-9][a-zA-Z0-9.:_@/-]{0,499})$/.exec(model);
  if (!match) throw new EvaluationInputError('Specify --model with a supported provider and model ID.');
  const custom = match[1] === 'custom';
  if (custom !== (baseURL !== undefined) || baseURL === '')
    throw new EvaluationInputError('Use --base-url only with a custom model. A custom model requires it.');
  if (baseURL) {
    const url = URL.parse(baseURL);
    if (
      !url ||
      url.username ||
      url.password ||
      /[?#]/.test(baseURL) ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    ) {
      throw new EvaluationInputError('Use an HTTPS or loopback provider URL without credentials, query or fragment.');
    }
  }
  return resolveAiAssistModelSettings({
    selectedModel: custom ? 'custom' : model,
    customModel: match[2]!,
    customProviderBaseURL: baseURL ?? '',
  });
}

// A private suite is a single sealed fixture manifest. Keep its paths,
// fixture IDs and validation errors out of public CLI output.
function loadHoldout() {
  try {
    const path =
      process.env.RIVET_GRAPH_BUILDER_HOLDOUT ??
      new URL('../../../../.data/graph-builder/holdout-v1.json', import.meta.url);
    const source = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
    if ('sha256:' + createHash('sha256').update(source).digest('hex') !== contract.protectedManifestSha256)
      throw new Error();
    const suite = parseGraphBuilderDevelopmentFixtureSet(JSON.parse(source));
    if (
      suite.fixtureSetVersion !== contract.suiteVersion ||
      suite.fixtures.some((f) => publicSuite.fixtures.some((p) => p.id === f.id || p.request === f.request))
    )
      throw new Error();
    return suite;
  } catch {
    throw new EvaluationInputError(
      'Protected evaluation suite is missing, invalid or does not match the pinned digest. Check RIVET_GRAPH_BUILDER_HOLDOUT.',
    );
  }
}

function parseOptions(args: string[]) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      live: { type: 'boolean' },
      model: { type: 'string' },
      reasoning: { type: 'string' },
      holdout: { type: 'boolean' },
      editing: { type: 'boolean' },
      samples: { type: 'string' },
      'base-url': { type: 'string' },
      fixture: { type: 'string', multiple: true },
      trials: { type: 'string' },
      'max-calls': { type: 'string' },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name === 'fixture') continue;
    if (seen.has(token.name)) throw new EvaluationInputError('Only --fixture can be repeated.');
    seen.add(token.name);
  }
  if (values.model === undefined && values['base-url'] !== undefined)
    throw new EvaluationInputError('A custom provider URL requires a model.');
  const selected = values.model === undefined ? undefined : selectModel(values.model, values['base-url']);
  const effort = values.reasoning ?? 'default';
  const choice =
    selected && graphBuilderReasoningOptions(selected).find((option) => (option.value || 'default') === effort);
  if (values.reasoning !== undefined && !choice)
    throw new EvaluationInputError('Choose --model and a supported --reasoning level for that model.');
  const model = selected && choice?.settings ? { ...selected, reasoning: choice.settings } : selected;
  if (values.holdout && (values.fixture || values.trials !== undefined))
    throw new EvaluationInputError('The protected evaluation must run all tasks and trials.');
  if (values.editing && values.holdout) throw new EvaluationInputError('Choose either --editing or --holdout.');
  if (values.samples !== undefined && (!values.editing || !/^[a-z0-9-]{1,64}$/.test(values.samples)))
    throw new EvaluationInputError('Use --samples with --editing and a short lowercase run name.');
  const suite = values.holdout ? loadHoldout() : values.editing ? editingSuite : publicSuite;
  const trials =
    values.trials === undefined
      ? policy.trials.nondeterministicProviderAttemptsPerFixture
      : positiveInteger(values.trials, '--trials');
  if (trials > policy.trials.nondeterministicProviderAttemptsPerFixture)
    throw new EvaluationInputError('The trial count exceeds the evaluation policy.');
  const maxCalls = values['max-calls'] === undefined ? undefined : positiveInteger(values['max-calls'], '--max-calls');
  let fixtureIds: string[];
  try {
    fixtureIds = selectGraphBuilderEvaluationFixtures(suite, values.fixture).map((f) => f.id);
  } catch {
    throw new EvaluationInputError(
      'Select each public fixture at most once. Run without arguments to list fixture IDs.',
    );
  }
  const plan = {
    fixtureSetVersion: suite.fixtureSetVersion,
    policyVersion: policy.policyVersion,
    transactionalPolicyVersion: GRAPH_BUILDER_POLICY_VERSION,
    provider: model?.provider ?? null,
    model: model?.model ?? null,
    pricingAvailable: model ? !!getChatV2SystemTokenPricing(model.provider, model.model) : null,
    reasoning: effort,
    holdout: !!values.holdout,
    ...(values.editing && { editing: true, samples: values.samples }),
    fixtureIds: values.holdout ? [] : fixtureIds,
    trialsPerFixture: trials,
    totalTrials: fixtureIds.length * trials,
    maxCalls: maxCalls ?? null,
  };
  if (!values.live) return { live: false as const, plan, model };
  if (!model || !maxCalls) throw new EvaluationInputError('Live evaluation requires --model and --max-calls.');
  return { live: true as const, plan, model, maxCalls, suite, fixtureIds };
}

function summarizeRun(
  run: GraphBuilderDevelopmentEvaluationRun,
  trials: ProviderTrials,
  fixtures: typeof publicSuite.fixtures,
) {
  const assisted = new Set(fixtures.filter((fixture) => fixture.localExamples).map((fixture) => fixture.id));
  const cases = run.observations.map((observation, index) => {
    const score = run.scores[index]!;
    const {
      fixtureId,
      trial,
      outcome,
      projectPreserved,
      changesMatched,
      answerMatched,
      exampleResults,
      providerAttempts,
    } = observation;
    return {
      fixtureId,
      trial,
      outcome,
      projectPreserved,
      changesMatched,
      answerMatched,
      exampleResults,
      ...(observation.reopened !== undefined && { inspection: observation.inspection, reopened: observation.reopened }),
      // Only host-owned categories belong in the public report.
      reviewReasons: observation.diagnostics
        .map((d) => d.code)
        .filter((code) =>
          [
            'layout-unmeasured',
            'layout-obstruction',
            'design-complexity',
            'design-duplicate',
            'applied-project-mismatch',
            'reopened-project-mismatch',
            'invalid-evaluation-project',
            'unmatched-graphs',
            'unmatched-wires',
            'unmatched-nodes',
            'unmatched-node-settings',
            'unmatched-node-layout',
            'unmatched-node-properties',
          ].includes(code),
        ),
      missedInteraction: observation.diagnostics.find((d) =>
        [
          'expected-answer',
          'expected-refine',
          'expected-reopen',
          'initial-apply-failed',
          'reopened-structure-changed',
          'initial-draft-failed',
          'refinement-failed',
          'local-examples-unverified',
        ].includes(d.code),
      )?.code,
      verdict: score.verdict,
      successful: score.successfulFixture,
      structuralScore: score.structuralScore,
      readability: score.readability,
      maintainability: score.maintainability,
      breakdown: score.breakdown,
      failedGates: Object.entries(score.gates)
        .filter(([, gate]) => gate.required && !gate.passed)
        .map(([key]) => key),
      ...trials.checkedTrialStats(observation),
      providerAttempts,
    };
  });
  return {
    successfulTrials: cases.filter((c) => c.successful).length,
    unverifiedTrials: cases.filter((c) => c.verdict === 'unverified').length,
    failedTrials: cases.filter((c) => c.verdict === 'failed').length,
    totalTrialDurationMs: cases.reduce((total, c) => total + c.durationMs, 0),
    provider: summarizeGraphBuilderProviderAttempts(cases.flatMap((c) => c.providerAttempts)),
    cohorts: run.aggregates,
    tasks: [...Map.groupBy(cases, (c) => c.fixtureId)].map(([fixtureId, trials]) => ({
      fixtureId,
      trials: trials.length,
      generation: assisted.has(fixtureId) ? 'example-assisted' : 'editor',
      behaviorPassed: trials[0]!.exampleResults.length
        ? trials.filter((t) => t.exampleResults.every((result) => result === 'passed')).length
        : null,
      examplesPerTrial: trials[0]!.exampleResults.length,
      designWarnings: trials.filter((t) => t.maintainability === 'review').length,
      layoutWarnings: trials.filter((t) => t.readability === 'review').length,
      passed: trials.filter((t) => t.successful).length,
      consistent: trials.length > 1 ? trials.every((t) => t.successful) : null,
    })),
    cases,
  };
}

const credentialKeys = {
  openai: 'openAiApiKey',
  anthropic: 'anthropicApiKey',
  google: 'googleApiKey',
  custom: 'customAiApiKey',
} as const;

// The SDK reads the process-wide fetch function. Only one evaluation may
// own it at a time, even when called directly from a test or another script.
let evaluationActive = false;

// Node command only. The caller supplies the transport so tests run the same
// policy and provider SDKs with a completely local HTTP response fixture.
export async function runGraphBuilderEvaluationCommand(
  args: string[],
  options: {
    getKey: () => string | undefined;
    send: typeof fetch;
    signal: AbortSignal;
  },
) {
  const config = parseOptions(args);
  const { plan } = config;
  if (config.live && evaluationActive)
    throw new EvaluationInputError('An evaluation is already running in this process.');
  const policySource = readFileSync(
    new URL('../../graphs/graph-builder-policy.rivet-project', import.meta.url),
    'utf8',
  );
  const [project] = deserializeProject(policySource);
  try {
    validateGraphBuilderPolicySetup(project, config.model);
  } catch {
    throw new EvaluationInputError('The Transactional policy or model configuration is invalid.');
  }
  if (!config.live) return { status: 'dry-run' as const, plan };
  const { model, maxCalls, suite, fixtureIds } = config;
  const apiKey = options.getKey()?.trim();
  if (!apiKey) throw new EvaluationInputError('Set RIVET_GRAPH_BUILDER_EVAL_API_KEY for the selected provider.');
  const runtimeSettings = resolveProcessSettings({ [credentialKeys[model.provider]]: apiKey });
  const trials = new ProviderTrials(model, maxCalls, options.send, options.signal);
  const settings = { assistModel: model, runtimeSettings, onChatV2CallFinished: trials.onCallFinished };
  const runner = createGraphBuilderPolicyRunner({ loadPolicyProject: async () => project });
  const adapter = createGraphBuilderEvaluationAdapter({
    createTrialCollector: trials.createTrialCollector,
    executePolicy: (turn, { abortSignal, reportActivity, onDispatch }) => {
      if (turn.phase === 'repairing')
        trials.recordRepair(
          turn.diagnostics.find((d) => d.ruleId.startsWith('example-') && d.severity === 'error')?.ruleId ??
            turn.diagnostics.at(-1)?.ruleId,
        );
      return runner.execute(turn, { ...settings, abortSignal, onActivity: reportActivity, onDispatch });
    },
  });

  const original = globalThis.fetch;
  evaluationActive = true;
  globalThis.fetch = trials.fetch;
  try {
    const result = await runGraphBuilderDevelopmentEvaluation({
      adapter: trials.wrap(adapter),
      fixtureSet: suite,
      stopForEditingReview: plan.editing,
      captureEditingSample: plan.samples ? editingSampleWriter(plan.samples, apiKey) : undefined,
      fixtureIds,
      trialsPerFixture: plan.trialsPerFixture,
      signal: trials.signal,
    });
    // Never serialize the harness observations, which can include generated graphs.
    const completeSuite =
      !plan.editing &&
      fixtureIds.length === suite.fixtures.length &&
      plan.trialsPerFixture === policy.trials.nondeterministicProviderAttemptsPerFixture;
    const summary = summarizeRun(result, trials, suite.fixtures);
    if (result.stoppedForReview) {
      return {
        status: 'stopped' as const,
        reason: 'editing-review' as const,
        plan,
        attempts: trials.attempts,
        ...summary,
      };
    }
    return {
      status: 'completed' as const,
      plan,
      ...summary,
      ...(plan.holdout && { cases: [], tasks: [] }),
      thresholds: completeSuite
        ? Object.fromEntries(
            Object.entries(result.aggregates).map(([cohort, candidate]) => [
              cohort,
              evaluateGraphBuilderCohortThreshold({ candidate, policy }),
            ]),
          )
        : null,
    };
  } catch (error) {
    if (!trials.stopped) throw error;
    return { status: 'stopped' as const, plan, reason: trials.stopped, attempts: plan.holdout ? [] : trials.attempts };
  } finally {
    globalThis.fetch = original;
    evaluationActive = false;
  }
}
