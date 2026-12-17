import type { InternalProcessContext } from '../ProcessContext.js';
import type { NodeId } from '../NodeBase.js';
import {
  createProfileHealthPermit,
  runBoundedHealthOperation,
  type LLMAttempt,
} from '../chat-v2/llmProfileFallback.js';
import {
  ClassifierProviderError,
  classifierFailureKind,
  classifierErrorMessage,
  getClassifierProvider,
  type ClassifierProviderEvaluationResult,
  type ClassifierProviderEvaluateArgs,
} from './providers.js';
import {
  classifierProfileHealthIdentity,
  classifierProfileHealthPolicy,
  classifierProfileResponseTimeout,
  type ClassifierProfileValue,
} from './profile.js';
import { prepareClassifierState, type ClassifierState } from './state.js';
import type { ClassifierQuestionDefinition } from './types.js';
import { getProfileDisplayName } from '../AgentResponseTracePresentation.js';
import { ClassifierValueBudget, classifierPreparationCheck } from './limits.js';
import { classifierArrayValues } from './json.js';
import { prepareClassifierQuestion } from './questions.js';

/** A candidate owns its arguments; it cannot mutate evidence retained for fallback. */
function snapshotProfileEvidence(
  state: ClassifierState,
  questions: readonly ClassifierQuestionDefinition[],
  budget: ClassifierValueBudget,
): ClassifierState & { questions: ClassifierQuestionDefinition[] } {
  const prepared = prepareClassifierState(state, budget);
  const copiedQuestions: ClassifierQuestionDefinition[] = [];
  for (const question of classifierArrayValues(questions, 'Questions'))
    copiedQuestions.push(prepareClassifierQuestion(question, budget).question);
  return {
    ...(prepared.kind === 'json' ? { state: prepared.value } : { state: '', stateMessages: prepared.messages }),
    questions: copiedQuestions,
  };
}

export function classifierProfileSummary(
  profiles: readonly ClassifierProfileValue[],
  attempts: readonly LLMAttempt[],
): string {
  return profiles
    .map((profile, index) => {
      const events = attempts.filter((attempt) => attempt.profileIndex === index);
      const terminal = events
        .filter((event) => event.stage !== 'health-gate' && event.stage !== 'health-update')
        .at(-1);
      const outcome =
        terminal?.skipReason === 'unreached'
          ? 'not reached'
          : terminal?.outcome === 'success'
            ? 'succeeded'
            : events.some((event) => event.outcome === 'skipped')
              ? 'suspended'
              : events.length
                ? 'failed'
                : 'not reached';
      const reason = outcome === 'failed' ? terminal?.error ?? terminal?.failureKind : undefined;
      const requests = events.filter((event) => event.attemptIndex !== undefined);
      const retryAt = events.findLast((event) => event.healthDisposition === 'deny')?.retryAt;
      const recovery =
        retryAt !== undefined && Number.isFinite(retryAt) && Math.abs(retryAt) <= 8.64e15
          ? `; next recovery attempt after ${new Date(retryAt).toISOString()}`
          : '';
      const healthUnavailable = events.some(
        (event) =>
          event.healthDisposition === 'fail-open' || (event.stage === 'health-update' && event.outcome === 'failure'),
      );
      const healthState = events.findLast(
        (event) => event.stage === 'health-update' && event.outcome === 'success',
      )?.healthState;
      const details = [
        reason ? ` — ${reason}` : '',
        requests.length > 1 ? `; ${requests.length} provider attempts` : '',
        outcome === 'suspended' ? recovery : '',
        healthUnavailable ? '; reliability service unavailable; profile was tried normally' : '',
        outcome !== 'suspended' && healthState === 'open' ? '; profile is suspended' : '',
        healthState === 'half-open' ? '; recovery attempt in progress' : '',
      ].join('');
      return `${index + 1}. ${getProfileDisplayName(profile.profileName, 'classifier') || 'Decision AI Profile'} (${profile.configuration.provider}/${profile.configuration.model}): ${outcome}${details}`;
    })
    .join('\n');
}

export class ClassifierProfileExhaustedError extends Error {
  constructor(
    readonly attempts: readonly LLMAttempt[],
    readonly summary: string,
    options?: ErrorOptions,
    readonly statusCode?: number,
  ) {
    const details = attempts
      .filter((attempt) => attempt.outcome === 'failure' || attempt.outcome === 'aborted')
      .map((attempt) => {
        const profile = `Profile ${(attempt.profileIndex ?? 0) + 1}${attempt.profileName ? ` (${getProfileDisplayName(attempt.profileName, 'classifier')})` : ''}`;
        const request = attempt.attemptIndex === undefined ? '' : ` attempt ${attempt.attemptIndex + 1}`;
        const status = attempt.status === undefined ? '' : ` (HTTP ${attempt.status})`;
        const reason = attempt.error ? `: ${attempt.error.replace(/\r\n|\r|\n/g, '\n  ')}` : '';
        return `${profile}, ${attempt.failureKind ?? attempt.stage}${request} ${attempt.outcome}${status}${reason}`;
      })
      .join('\n');
    super(
      `Decision AI profile chain exhausted.\n${summary}${details ? `\n\nAttempt details:\n${details}` : ''}`,
      options,
    );
    // Human-visible error prefix only; the exported class and instanceof contract stay unchanged.
    this.name = 'DecisionAIProfileExhaustedError';
  }
}

export async function runClassifierProfiles(input: {
  profiles: readonly ClassifierProfileValue[];
  state: ClassifierState;
  questions: ClassifierQuestionDefinition[];
  context: InternalProcessContext;
  nodeId: NodeId;
  deadline?: number;
  retryOnNon200?: boolean;
  retryOnNon200RepeatTimes?: number;
  retryOnNon200CooldownMs?: number;
  onAttempt: (attempt: LLMAttempt) => void;
  onRequestBody?: ClassifierProviderEvaluateArgs['onRequestBody'];
  onResponseBody?: ClassifierProviderEvaluateArgs['onResponseBody'];
}): Promise<{
  result: ClassifierProviderEvaluationResult;
  provider: ReturnType<typeof getClassifierProvider>;
  model: string;
  tokenPricing?: ClassifierProviderEvaluateArgs['tokenPricing'];
}> {
  const attempts: LLMAttempt[] = [];
  const { context } = input;
  const deadline = input.deadline ?? Infinity;
  let lastError: unknown;
  let httpFailuresOnly = true;
  let lastHttpStatus: number | undefined;
  const record = (attempt: LLMAttempt) => {
    const event = {
      ...attempt,
      ...(attempt.stage === 'health-update' && attempt.outcome === 'failure'
        ? { error: 'Decision AI profile health service unavailable.' }
        : {}),
      family: 'classifier' as const,
      profileName: input.profiles[attempt.profileIndex ?? 0]?.profileName,
    };
    attempts.push(event);
    try {
      input.onAttempt(structuredClone(event));
    } catch {
      /* Observation only. */
    }
  };
  for (let profileIndex = 0; profileIndex < input.profiles.length; profileIndex++) {
    context.signal.throwIfAborted();
    if (Date.now() >= deadline) {
      lastError = new ClassifierProviderError('Decision AI overall deadline expired.', 'timeout');
      const profile = input.profiles[profileIndex]!;
      record({
        roundIndex: 0,
        profileIndex,
        provider: profile.configuration.provider,
        model: profile.configuration.model,
        stage: 'request',
        outcome: 'failure',
        failureKind: 'timeout',
        error: 'Decision AI overall deadline expired.',
      });
      httpFailuresOnly = false;
      break;
    }
    const profile = input.profiles[profileIndex]!;
    const provider = getClassifierProvider(profile.configuration.provider);
    const model = profile.configuration.model;
    const policy = classifierProfileHealthPolicy(profile.configuration);
    const store = context.llmProfileHealthStore;
    const health =
      policy && store && context.project?.metadata.id
        ? { policy, identity: classifierProfileHealthIdentity(profile, context.project.metadata.id, input.nodeId) }
        : undefined;
    const base = { roundIndex: 0, profileIndex, provider: provider.id, model, profileHealthKey: health?.identity.key };
    let observedRequest = false;
    let observedAbort = false;
    let lastPhysicalFailure: { kind?: ClassifierProviderError['kind']; status?: number } | undefined;
    let permit: ReturnType<typeof createProfileHealthPermit> | undefined;
    if (health && store) {
      try {
        const begin = await runBoundedHealthOperation({
          operation: 'begin',
          timeoutMs: Math.max(1, Math.min(2000, deadline - Date.now())),
          signal: context.signal,
          run: () => store.begin(health),
          onLateResolve: async (late) => {
            if (late.disposition === 'allow' && late.permitId)
              await store.finish({ ...health, permitId: late.permitId, outcome: 'ignored' });
          },
        });
        if (begin.disposition === 'deny') {
          record({
            ...base,
            stage: 'health-gate',
            outcome: 'skipped',
            healthDisposition: 'deny',
            healthState: begin.state,
            retryAt: begin.retryAt,
            error: 'Decision AI profile is suspended.',
          });
          continue;
        }
        if (!begin.permitId) throw new Error('Profile health service did not return a permit.');
        record({
          ...base,
          stage: 'health-gate',
          outcome: 'success',
          healthDisposition: 'allow',
          healthState: begin.state,
        });
        permit = createProfileHealthPermit({
          candidate: { ...base, health },
          healthStore: store,
          permitId: begin.permitId,
          state: begin.state,
          roundIndex: 0,
          profileIndex,
          operationTimeoutMs: 2000,
          executionCorrelationId: context.llmProfileHealthExecutionCorrelationId,
          signal: context.signal,
          recordAttempt: record,
        });
      } catch {
        context.signal.throwIfAborted();
        record({
          ...base,
          stage: 'health-gate',
          outcome: 'failure',
          healthDisposition: 'fail-open',
          error: 'Decision AI profile health service unavailable.',
        });
      }
    }
    try {
      context.signal.throwIfAborted();
      if (!provider.browserExecutionSupported && context.executor === 'browser')
        throw new ClassifierProviderError('Decision AI provider requires the Node executor.', 'capability');
      if (!profile.credential.value?.trim())
        throw new ClassifierProviderError('Decision AI Profile API key is not set.', 'configuration');
      const remainingMs = deadline - Date.now();
      // Match LLM profiles: suspension deadlines require enabled, host-backed health.
      const timeoutMs = health
        ? Math.min(classifierProfileResponseTimeout(profile.configuration), remainingMs)
        : remainingMs;
      if (timeoutMs <= 0) throw new ClassifierProviderError('Decision AI overall deadline expired.', 'timeout');
      const candidateDeadline = Math.min(deadline, Date.now() + timeoutMs);
      const evidence = snapshotProfileEvidence(
        input.state,
        input.questions,
        new ClassifierValueBudget(classifierPreparationCheck(context.signal, candidateDeadline)),
      );
      const result = await provider.evaluate({
        ...evidence,
        apiKey: profile.credential.value,
        tokenPricing: profile.configuration.tokenPricing,
        model,
        ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
        deadline: Number.isFinite(candidateDeadline) ? candidateDeadline : undefined,
        signal: context.signal,
        retryOnNon200: input.retryOnNon200,
        retryOnNon200RepeatTimes: input.retryOnNon200RepeatTimes,
        retryOnNon200CooldownMs: input.retryOnNon200CooldownMs,
        onRequestBody: input.onRequestBody,
        onResponseBody: input.onResponseBody,
        onAttempt: ({ kind, ...attempt }) => {
          observedRequest = true;
          observedAbort = attempt.outcome === 'aborted';
          lastPhysicalFailure = attempt.outcome === 'failure' ? { kind, status: attempt.status } : undefined;
          record({
            ...base,
            ...attempt,
            stage: kind === 'response-validation' || kind === 'response-parsing' ? 'response-validation' : 'request',
            failureKind: kind ? classifierFailureKind(kind, attempt.status) : undefined,
            timeoutKind: kind === 'timeout' && health ? 'response' : undefined,
          });
        },
      });
      context.signal.throwIfAborted();
      if (Date.now() >= deadline) throw new ClassifierProviderError('Decision AI overall deadline expired.', 'timeout');
      await permit?.finish('healthy');
      context.signal.throwIfAborted();
      if (Date.now() >= deadline) throw new ClassifierProviderError('Decision AI overall deadline expired.', 'timeout');
      for (let unreached = profileIndex + 1; unreached < input.profiles.length; unreached++) {
        const candidate = input.profiles[unreached]!;
        record({
          roundIndex: 0,
          profileIndex: unreached,
          provider: candidate.configuration.provider,
          model: candidate.configuration.model,
          stage: 'configuration',
          outcome: 'skipped',
          skipReason: 'unreached',
        });
      }
      return { result, provider, model, tokenPricing: profile.configuration.tokenPricing };
    } catch (error) {
      lastError = error;
      const providerError = error instanceof ClassifierProviderError ? error : undefined;
      const httpFailure =
        providerError?.kind === 'http' &&
        providerError.statusCode !== undefined &&
        (providerError.statusCode < 200 || providerError.statusCode >= 300);
      httpFailuresOnly &&= httpFailure;
      if (httpFailure) lastHttpStatus = providerError.statusCode;
      const alreadyReported =
        (context.signal.aborted && observedAbort) ||
        (providerError &&
          lastPhysicalFailure?.kind === providerError.kind &&
          (providerError.kind !== 'http' || lastPhysicalFailure.status === providerError.statusCode));
      if (!alreadyReported)
        record({
          ...base,
          stage: providerError
            ? providerError.kind === 'configuration' || providerError.kind === 'capability'
              ? 'configuration'
              : providerError.kind === 'response-validation' || providerError.kind === 'response-parsing'
                ? 'response-validation'
                : 'request'
            : 'configuration',
          failureKind: context.signal.aborted
            ? undefined
            : providerError
              ? classifierFailureKind(providerError.kind, providerError.statusCode)
              : 'configuration',
          outcome: context.signal.aborted ? 'aborted' : 'failure',
          status: providerError?.statusCode,
          error: classifierErrorMessage(error, profile.credential.value),
          timeoutKind: !context.signal.aborted && providerError?.kind === 'timeout' && health ? 'response' : undefined,
        });
      const unhealthy =
        providerError?.kind === 'timeout' ||
        providerError?.kind === 'transport' ||
        (providerError?.kind === 'http' &&
          (providerError.statusCode === 408 ||
            providerError.statusCode === 429 ||
            (providerError.statusCode ?? 0) >= 500));
      await permit?.finish(!context.signal.aborted && observedRequest && unhealthy ? 'unhealthy' : 'ignored');
      context.signal.throwIfAborted();
      if (Date.now() >= deadline) {
        httpFailuresOnly = false;
        lastError = new ClassifierProviderError('Decision AI overall deadline expired.', 'timeout', undefined, {
          cause: error,
        });
        if (providerError?.kind !== 'timeout')
          record({
            ...base,
            stage: 'request',
            outcome: 'failure',
            error: 'Decision AI overall deadline expired.',
            failureKind: 'timeout',
          });
        break;
      }
    }
  }
  // Classify terminal candidate failures, not discarded physical retries or
  // observability events. The final cause alone cannot describe a mixed chain.
  throw new ClassifierProfileExhaustedError(
    attempts,
    classifierProfileSummary(input.profiles, attempts),
    { cause: lastError },
    httpFailuresOnly ? lastHttpStatus : undefined,
  );
}
