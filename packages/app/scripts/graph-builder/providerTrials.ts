import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { ChatV2CallFinishedEvent } from '@valerypopoff/rivet2-core';
import type { ResolvedAiAssistModelSettings } from '../../src/utils/aiAssistModelSettings.js';
import {
  auditGraphBuilderSyntheticCanaries,
  describeGraphBuilderProviderUsage,
  graphBuilderProviderUsageSchema,
  type GraphBuilderEvaluationAdapter,
  type GraphBuilderEvaluationAuditSurface,
  type GraphBuilderEvaluationObservation,
  type GraphBuilderEvaluationTrialCollector,
  type GraphBuilderProviderAttempt,
  type GraphBuilderProviderUsage,
  type GraphBuilderSyntheticCanary,
} from '../../src/features/graphBuilder/evaluation/index.js';

type StopReason =
  | 'call-limit'
  | 'unexpected-request'
  | 'unsafe-request'
  | 'provider-access'
  | 'rate-limit'
  | 'accounting-error'
  | 'canceled';
type TrialId = Pick<GraphBuilderEvaluationObservation, 'fixtureId' | 'trial'>;
// Only fixed host categories can enter a report. Diagnostic text, identifiers
// and plugin-specific rules may contain project or provider content.
const repairReasons = new Set([
  'diff-hunk-count-mismatch',
  'invalid-unified-diff',
  'diff-context-mismatch',
  'expected-draft-revision',
  'invalid-graph-document',
  'replacement-requires-complete-document',
  'invalid-policy-decision',
  'example-output-mismatch',
  'example-boundary-mismatch',
  'example-execution-error',
  'example-invalid-graph',
]);
type TrialRecord = {
  id: TrialId;
  attempts: GraphBuilderProviderAttempt[];
  durationMs: number;
  repairReasons: string[];
};
type Trial = {
  canaries: readonly GraphBuilderSyntheticCanary[];
  surfaces: GraphBuilderEvaluationAuditSurface[];
  attempts: GraphBuilderProviderAttempt[];
  repairReasons: string[];
  pending?: { attempt: GraphBuilderProviderAttempt; start: number };
  closed: boolean;
};

function trialKey({ fixtureId, trial }: TrialId) {
  return [fixtureId, trial].join('/');
}

function usage(event?: ChatV2CallFinishedEvent): GraphBuilderProviderUsage {
  const inputTokens = event?.normalizedUsage?.promptTokens ?? null;
  const outputTokens = event?.normalizedUsage?.completionTokens ?? null;
  const totalTokens = event?.normalizedUsage?.totalTokens ?? null;
  const costUsd = event?.pricing.status === 'known' ? event.pricing.costUsd ?? null : null;
  // The normalized cached-token count also includes writes. Only reads measure reuse.
  const cacheReadTokens = event?.rawUsage?.inputTokenDetails?.cacheReadTokens;
  const measurements = { inputTokens, outputTokens, totalTokens, costUsd, cacheReadTokens };
  return { ...measurements, ...describeGraphBuilderProviderUsage(measurements) };
}

function requestShape(body: Record<string, unknown>) {
  const shape = Object.keys(body)
    .sort()
    .map((key) => {
      const value = body[key];
      return [key, Array.isArray(value) ? ['array', value.length] : value === null ? 'null' : typeof value];
    });
  return 'sha256:' + createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

const origins = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
};

// The SDK issues fetches inside Core. Keep the wire boundary in the standalone
// Node process. Late callbacks must never charge a subsequent fixture.
export class ProviderTrials {
  readonly #context = new AsyncLocalStorage<Trial>();
  readonly #stop = new AbortController();
  readonly signal: AbortSignal;
  readonly #records = new Map<string, TrialRecord>();
  #callCount = 0;
  readonly #origin: string;

  constructor(
    private readonly model: ResolvedAiAssistModelSettings,
    private readonly maxCalls: number,
    private readonly send: typeof fetch,
    signal: AbortSignal,
  ) {
    this.signal = AbortSignal.any([this.#stop.signal, signal]);
    this.#origin = model.provider === 'custom' ? new URL(model.customProviderBaseURL!).origin : origins[model.provider];
  }

  get stopped(): StopReason | undefined {
    return this.#stop.signal.aborted ? this.#stop.signal.reason : this.signal.aborted ? 'canceled' : undefined;
  }

  #halt(reason: StopReason): never {
    this.#stop.abort(reason);
    throw new Error(reason);
  }

  get attempts() {
    return [...this.#records.values()].flatMap(({ id, attempts }) =>
      attempts.map((attempt) => ({ ...id, ...attempt })),
    );
  }

  recordRepair(ruleId: string | undefined) {
    const trial = this.#context.getStore() ?? this.#halt('accounting-error');
    if (!trial.closed) trial.repairReasons.push(ruleId && repairReasons.has(ruleId) ? ruleId : 'other');
  }

  checkedTrialStats(observation: GraphBuilderEvaluationObservation) {
    const record = this.#records.get(trialKey(observation));
    if (
      !record ||
      record.attempts.length !== observation.providerAttempts.length ||
      record.attempts.some((a, i) => a.attemptId !== observation.providerAttempts[i]?.attemptId)
    ) {
      this.#halt('accounting-error');
    }
    return { durationMs: record.durationMs, repairReasons: record.repairReasons };
  }

  wrap(adapter: GraphBuilderEvaluationAdapter): GraphBuilderEvaluationAdapter {
    return async (input) => {
      this.signal.throwIfAborted();
      const id = { fixtureId: input.fixture.id, trial: input.trial };
      const trial: Trial = {
        canaries: input.fixture.syntheticCanaries,
        surfaces: [],
        attempts: [],
        repairReasons: [],
        closed: false,
      };
      const start = performance.now();
      try {
        return await this.#context.run(trial, adapter, input);
      } finally {
        trial.closed = true;
        this.#records.set(trialKey(id), {
          id,
          attempts: trial.attempts,
          repairReasons: trial.repairReasons,
          durationMs: performance.now() - start,
        });
        if (trial.pending) {
          trial.pending.attempt.durationMs = performance.now() - trial.pending.start;
          if (this.stopped === 'canceled') trial.pending.attempt.outcome = 'canceled';
          else if (!this.stopped) this.#halt('accounting-error');
        }
      }
    };
  }

  createTrialCollector = (): GraphBuilderEvaluationTrialCollector => {
    const trial = this.#context.getStore() ?? this.#halt('accounting-error');
    return {
      takeAuditedSurfaces: () => trial.surfaces.splice(0),
      takeProviderAttempts: () => trial.attempts,
    };
  };

  onCallFinished = (event: ChatV2CallFinishedEvent) => {
    const trial = this.#context.getStore();
    if (!trial || trial.closed || this.stopped) return;
    if (!trial.pending) {
      // A local failure can happen before fetch. A completed response must
      // always match a measured request in the same trial.
      if (event.outcome === 'success') this.#halt('accounting-error');
      return;
    }
    if (event.provider !== this.model.provider || event.model !== this.model.model) this.#halt('accounting-error');
    const { attempt, start } = trial.pending;
    attempt.durationMs = event.durationMs ?? performance.now() - start;
    attempt.outcome =
      event.outcome === 'success' ? 'success' : event.outcome === 'aborted' ? 'canceled' : 'provider-error';
    trial.pending = undefined;
    const measured = graphBuilderProviderUsageSchema.safeParse(usage(event));
    if (!measured.success) this.#halt('accounting-error');
    attempt.usage = measured.data;
  };

  fetch: typeof fetch = async (input, init) => {
    const trial = this.#context.getStore();
    if (!trial || trial.closed) throw new Error('No active evaluation trial');
    this.signal.throwIfAborted();
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.origin !== this.#origin) this.#halt('unexpected-request');
    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      this.#halt('unexpected-request');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) this.#halt('unexpected-request');
    // Google selects its model in the URL. Other SDKs include it in the JSON.
    if (this.model.provider === 'google') {
      const id = this.model.model.replace(/^models\//, '');
      if (
        !url.pathname.endsWith('/' + id + ':generateContent') &&
        !url.pathname.endsWith('/' + id + ':streamGenerateContent')
      )
        this.#halt('unexpected-request');
    } else if (!('model' in body) || body.model !== this.model.model) {
      this.#halt('unexpected-request');
    }
    // Check the serialized SDK payload before dispatch. Credentials are never
    // stored alongside the transient body or copied into an evaluation result.
    if (trial.canaries.length) {
      const findings = auditGraphBuilderSyntheticCanaries(
        { body, url: request.url, headers: Object.fromEntries(request.headers) },
        trial.canaries,
      );
      if (findings.some((f) => f.locations.length)) this.#halt('unsafe-request');
      trial.surfaces.push({ kind: 'provider-wire', label: 'request-' + (trial.surfaces.length + 1), value: body });
    }

    this.signal.throwIfAborted();
    request.signal.throwIfAborted();
    if (trial.closed) throw new Error('Evaluation trial ended');
    if (trial.pending) this.#halt('accounting-error');
    if (this.#callCount >= this.maxCalls) this.#halt('call-limit');
    const attempt: GraphBuilderProviderAttempt = {
      attemptId: 'request-' + ++this.#callCount,
      parentAttemptId: null,
      provider: this.model.provider,
      model: this.model.model,
      providerVersion: null,
      outcome: 'provider-error',
      requestShapeSha256: requestShape(body as Record<string, unknown>),
      durationMs: 0,
      usage: usage(),
    };
    const start = performance.now();
    trial.pending = { attempt, start };
    trial.attempts.push(attempt);
    const signal = AbortSignal.any([this.signal, request.signal]);
    const response = await this.send(request, { redirect: 'error', signal });
    if (signal.aborted || [401, 402, 403, 429].includes(response.status)) {
      void response.body?.cancel().catch(() => {});
      // A response arriving after cancellation must not change the stop reason.
      signal.throwIfAborted();
      attempt.durationMs = performance.now() - start;
      trial.pending = undefined;
      this.#halt(response.status === 429 ? 'rate-limit' : 'provider-access');
    }
    return response;
  };
}
