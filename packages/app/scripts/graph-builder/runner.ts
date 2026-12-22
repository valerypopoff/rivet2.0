import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { deserializeProject, getChatV2SystemTokenPricing, resolveProcessSettings } from '@valerypopoff/rivet2-core';
import {
  resolveAiAssistModelSettings,
  type ResolvedAiAssistModelSettings,
} from '../../src/utils/aiAssistModelSettings.js';
import { createBundledLegacyGraphBuilderAgentExecutor } from '../../src/features/graphBuilder/legacyGraphCreatorAgentExecutor.js';
import {
  createGraphBuilderPolicyRunner,
  GRAPH_BUILDER_POLICY_VERSION,
  validateGraphBuilderPolicySetup,
} from '../../src/features/graphBuilder/policyRunner.js';
import {
  checkedGraphBuilderDevelopmentFixtures as suite,
  checkedGraphBuilderEvaluationPolicy as policy,
  createHardenedLegacyGraphBuilderEvaluationAdapter,
  createPlanBGraphBuilderEvaluationAdapter,
  runGraphBuilderDevelopmentComparison,
  selectGraphBuilderEvaluationFixtures,
  summarizeGraphBuilderProviderAttempts,
  type GraphBuilderDevelopmentEvaluationRun,
} from '../../src/features/graphBuilder/evaluation/index.js';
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

function parseOptions(args: string[]) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      live: { type: 'boolean' },
      model: { type: 'string' },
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
  const model = values.model === undefined ? undefined : selectModel(values.model, values['base-url']);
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
    fixtureIds,
    trialsPerFixture: trials,
    totalTrials: 2 * fixtureIds.length * trials,
    maxCalls: maxCalls ?? null,
  };
  if (!values.live) return { live: false as const, plan, model };
  if (!model || !maxCalls) throw new EvaluationInputError('Live evaluation requires --model and --max-calls.');
  return { live: true as const, plan, model, maxCalls };
}

function summarizeRun(run: GraphBuilderDevelopmentEvaluationRun, trials: ProviderTrials) {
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
      verdict: score.verdict,
      successful: score.successfulFixture,
      structuralScore: score.structuralScore,
      breakdown: score.breakdown,
      failedGates: Object.entries(score.gates)
        .filter(([, gate]) => gate.required && !gate.passed)
        .map(([key]) => key),
      ...trials.checkedTrialStats(observation),
      providerAttempts,
    };
  });
  return {
    slot: run.resultSlot,
    successfulTrials: cases.filter((c) => c.successful).length,
    unverifiedTrials: cases.filter((c) => c.verdict === 'unverified').length,
    failedTrials: cases.filter((c) => c.verdict === 'failed').length,
    totalTrialDurationMs: cases.reduce((total, c) => total + c.durationMs, 0),
    provider: summarizeGraphBuilderProviderAttempts(cases.flatMap((c) => c.providerAttempts)),
    cohorts: run.aggregates[run.resultSlot],
    cases,
  };
}

const credentialKeys = {
  openai: 'openAiApiKey',
  anthropic: 'anthropicApiKey',
  google: 'googleApiKey',
  custom: 'customAiApiKey',
} as const;

// The SDK reads the process-wide fetch function. Only one comparison may
// own it at a time, even when called directly from a test or another script.
let comparisonActive = false;

// Node command only. The caller supplies the transport so tests run the same
// policies and provider SDKs with a completely local HTTP response fixture.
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
  if (config.live && comparisonActive)
    throw new EvaluationInputError('A comparison is already running in this process.');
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
  const { model, maxCalls } = config;
  const apiKey = options.getKey()?.trim();
  if (!apiKey) throw new EvaluationInputError('Set RIVET_GRAPH_BUILDER_EVAL_API_KEY for the selected provider.');
  const runtimeSettings = resolveProcessSettings({ [credentialKeys[model.provider]]: apiKey });
  const trials = new ProviderTrials(model, maxCalls, options.send, options.signal);
  const settings = { assistModel: model, runtimeSettings, onChatV2CallFinished: trials.onCallFinished };
  const projectSource = readFileSync(new URL('../../graphs/graph-creator.rivet-project', import.meta.url), 'utf8');
  const runner = createGraphBuilderPolicyRunner({ loadPolicyProject: async () => project });
  const legacy = createHardenedLegacyGraphBuilderEvaluationAdapter({
    createTrialCollector: trials.createTrialCollector,
    executeAgent: createBundledLegacyGraphBuilderAgentExecutor({ ...settings, projectSource }),
  });
  const planB = createPlanBGraphBuilderEvaluationAdapter({
    createTrialCollector: trials.createTrialCollector,
    executePolicy: (turn, { abortSignal, reportActivity }) => {
      if (turn.phase === 'repairing') trials.recordRepair(turn.diagnostics.at(-1)?.ruleId);
      return runner.execute(turn, { ...settings, abortSignal, onActivity: reportActivity });
    },
  });

  const original = globalThis.fetch;
  comparisonActive = true;
  globalThis.fetch = trials.fetch;
  try {
    const result = await runGraphBuilderDevelopmentComparison({
      hardenedLegacyAdapter: trials.wrap(legacy),
      planBAdapter: trials.wrap(planB),
      fixtureIds: plan.fixtureIds,
      trialsPerFixture: plan.trialsPerFixture,
      signal: trials.signal,
    });
    // Never serialize the harness observations, which can include generated graphs.
    const completeSuite =
      plan.fixtureIds.length === suite.fixtures.length &&
      plan.trialsPerFixture === policy.trials.nondeterministicProviderAttemptsPerFixture;
    return {
      status: 'completed' as const,
      plan,
      hardenedLegacy: summarizeRun(result.hardenedLegacy, trials),
      transactional: summarizeRun(result.planB, trials),
      thresholds: completeSuite ? result.thresholds : null,
    };
  } catch (error) {
    if (!trials.stopped) throw error;
    return { status: 'stopped' as const, plan, reason: trials.stopped, attempts: trials.attempts };
  } finally {
    globalThis.fetch = original;
    comparisonActive = false;
  }
}
