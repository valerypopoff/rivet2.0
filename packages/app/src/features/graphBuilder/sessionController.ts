import { type GraphId, newId } from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import {
  GRAPH_BUILDER_LIMITS,
  GRAPH_BUILDER_PROTOCOL_VERSION,
  getGraphBuilderDecisionRepair,
  parseGraphBuilderDecision,
  parseGraphBuilderDocumentPatchResult,
  parseGraphBuilderReadResult,
  parseGraphValidationResult,
  toBoundedGraphBuilderIdentifier,
  type GraphBuilderDecision,
  type GraphBuilderAuthoringProject as AuthoringProject,
  type GraphBuilderDocumentPatchResult,
  type GraphBuilderProjectDraftDelta,
  type GraphBuilderReadRequest,
  type GraphBuilderReadResult,
  type GraphBuilderSessionResult,
  type GraphDiagnostic,
  type GraphDraftDelta,
  type GraphValidationResult,
} from '../../domain/graphBuilder/index.js';
import { preparePolicyTurn, canReplaceDocument, compactTranscriptItem, portableByteLength } from './sessionContext.js';
import { waitForGraphBuilderTask } from './sessionTask.js';
import { SessionProgress, policyDiagnostics } from './sessionProgress.js';
import type { GraphBuilderReadExecutor } from './readExecutor.js';
import type { GraphBuilderCommitOutcome } from './editorGateway.js';
import type { GraphBuilderExampleCheck } from './exampleVerification.js';
import { toPortableBaseIdentity, type GraphBuilderBaseIdentity } from './identity.js';
import {
  policyUsageTotals,
  parsePolicyUsage,
  readPolicyField,
  type GraphBuilderPolicyUsage,
  type GraphBuilderPolicyReservation,
} from './policyUsage.js';
import type { VirtualGraphPolicyWorkspaceContext, VirtualGraphWorkspace } from './virtualGraphWorkspace.js';

export type GraphBuilderPolicyTurn = {
  protocolVersion: number;
  policyVersion: string;
  sessionId: string;
  turnId: string;
  attemptId: string;
  phase: GraphBuilderPolicyPhase;
  userRequest: string;
  draftRevision: number;
  workspace: VirtualGraphPolicyWorkspaceContext;
  transcript: GraphBuilderTranscriptItem[];
  contextResults: GraphBuilderReadResult[];
  diagnostics: GraphDiagnostic[];
  remainingBudget: GraphBuilderRemainingBudget;
  contextMode: 'full' | 'compacted';
};

export type GraphBuilderPolicyPhase = 'gathering-context' | 'editing' | 'reviewing' | 'repairing';

export type GraphBuilderPolicyExecutionResult = {
  protocolVersion: number;
  policyVersion: string;
  sessionId: string;
  turnId: string;
  attemptId: string;
  decision: GraphBuilderDecision;
  usage: GraphBuilderPolicyUsage;
};

export type GraphBuilderMessage = { role: 'user' | 'assistant'; text: string; draftRevision?: number };

export type GraphBuilderFullTranscriptItem =
  | {
      type: 'refinement';
      turnId: string;
      draftRevision: number;
      previousSummary: string;
      request: string;
    }
  | {
      type: 'decision';
      turnId: string;
      draftRevision: number;
      decision: GraphBuilderDecision;
    }
  | {
      type: 'read-result';
      turnId: string;
      draftRevision: number;
      result: GraphBuilderReadResult;
    }
  | {
      type: 'patch-result';
      turnId: string;
      draftRevision: number;
      result: GraphBuilderDocumentPatchResult;
    }
  | {
      type: 'clarification-answer';
      turnId: string;
      draftRevision: number;
      answer: string;
    };

export type GraphBuilderCompactedTranscriptItem = {
  type: 'compacted';
  originalType: GraphBuilderFullTranscriptItem['type'];
  patchId?: string;
  turnId: string;
  draftRevision: number;
  digest: string;
  summary: string;
};

export type GraphBuilderTranscriptItem = GraphBuilderFullTranscriptItem | GraphBuilderCompactedTranscriptItem;

export type GraphBuilderRemainingBudget = {
  policyAttempts: number;
  repairAttempts: number;
  milliseconds: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costUnknown?: boolean;
};

export type GraphBuilderSessionLimits = {
  maxPolicyAttempts: number;
  maxRepairAttempts: number;
  maxWallTimeMs: number;
  maxInactivityMs: number;
  maxTranscriptBytes: number;
  maxPolicyTurnBytes: number;
  clarificationTtlMs: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxCostUsd: number;
};

export const DEFAULT_GRAPH_BUILDER_SESSION_LIMITS: GraphBuilderSessionLimits = {
  maxPolicyAttempts: 32,
  maxRepairAttempts: 4,
  maxWallTimeMs: 15 * 60_000,
  maxInactivityMs: 4 * 60_000,
  maxTranscriptBytes: 96 * 1024,
  maxPolicyTurnBytes: 256_000,
  clarificationTtlMs: 10 * 60_000,
  maxInputTokens: 500_000,
  maxOutputTokens: 100_000,
  maxCostUsd: 25,
};

type PreviewCheckpoint = { preview: GraphBuilderPreview } & ReturnType<VirtualGraphWorkspace['checkpoint']>;
export type GraphBuilderPreview = {
  // A restored revision can be reused for a different edit.
  previewId: string;
  lastEdit?: { notice?: string; fromRevision: number; graphs: ReturnType<VirtualGraphWorkspace['getLastEditGraphs']> };
  /** A later draft could not rerun previously failing examples. */
  unresolvedExampleRevision?: number;
  examples?: Exclude<GraphBuilderExampleCheck, { status: 'failed' }>;
  canRefine?: boolean;
  delta: GraphBuilderProjectDraftDelta;
  diagnostics: GraphDiagnostic[];
  draftRevision: number;
  summary: string;
};

export type GraphBuilderSessionViewState =
  | { status: 'created'; sessionId: string }
  | {
      status: GraphBuilderPolicyPhase;
      sessionId: string;
      policyAttempts: number;
      progress: string;
    }
  | {
      status: 'awaiting-user';
      refining: boolean;
      sessionId: string;
      turnId: string;
      question: string;
      resumeToken: string;
      expiresAt: number;
    }
  | {
      status: 'ready-for-preview';
      refinementIssue?: string;
      sessionId: string;
      preview: GraphBuilderPreview;
    }
  | { status: 'committing'; sessionId: string; preview: GraphBuilderPreview }
  | {
      status:
        | 'committed'
        | 'no-change'
        | 'cannot-complete'
        | 'discarded'
        | 'canceled'
        | 'failed'
        | 'budget-exhausted'
        | 'conflicted'
        | 'expired';
      sessionId: string;
      result: GraphBuilderSessionResult;
      retainedPreview?: GraphBuilderPreview;
      behavior?: { revision: number; check: GraphBuilderExampleCheck };
    };

export type GraphBuilderTerminalViewState = Extract<
  GraphBuilderSessionViewState,
  { result: GraphBuilderSessionResult }
>;

export function isGraphBuilderTerminalViewState(
  state: GraphBuilderSessionViewState,
): state is GraphBuilderTerminalViewState {
  return 'result' in state;
}

export const GRAPH_BUILDER_METRICS_VERSION = 1 as const;

export type GraphBuilderMetricsEvent = {
  protocolVersion: typeof GRAPH_BUILDER_METRICS_VERSION;
  outcome: GraphBuilderSessionResult['status'];
  failureCode?: string;
  durationMs: number;
  policyAttempts: number;
  repairAttempts: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  usageCompleteness: 'complete' | 'partial' | 'unavailable';
};

export interface GraphBuilderMetricsSink {
  record(event: GraphBuilderMetricsEvent): void;
}

export const NOOP_GRAPH_BUILDER_METRICS_SINK: GraphBuilderMetricsSink = Object.freeze({
  record() {
    // Deliberately empty. Products may inject a privacy-reviewed local sink.
  },
});

export type GraphBuilderSessionControllerOptions = {
  base: GraphBuilderBaseIdentity;
  initialDiagnostics?: readonly GraphDiagnostic[];
  buildWorkspaceContext(): VirtualGraphPolicyWorkspaceContext;
  commit(input: { draft: AuthoringProject; draftRevision: number; summary: string }): GraphBuilderCommitOutcome;
  executePolicy(
    turn: GraphBuilderPolicyTurn,
    abortSignal: AbortSignal,
    reportActivity: () => void,
    onDispatch: (reservation: GraphBuilderPolicyReservation) => void,
  ): Promise<GraphBuilderPolicyExecutionResult>;
  kernel: Pick<
    VirtualGraphWorkspace,
    | 'access'
    | 'checkpoint'
    | 'getEditNotice'
    | 'getLastEditGraphs'
    | 'compose'
    | 'editHelpers'
    | 'applyDocumentPatch'
    | 'replaceDocument'
    | 'getDraft'
    | 'getProjectDraftDelta'
    | 'getDraftRevision'
    | 'hasDraftChanges'
  >;
  limits?: Partial<GraphBuilderSessionLimits>;
  metricsSink?: GraphBuilderMetricsSink;
  policyVersion: string;
  read: GraphBuilderReadExecutor['execute'];
  request: string;
  sessionId?: string;
  validateDraft(draft: AuthoringProject): GraphValidationResult;
  verifyExamples?(draft: AuthoringProject, signal: AbortSignal): Promise<GraphBuilderExampleCheck>;
  verifyIdentity(): {
    matches: boolean;
    currentFingerprint: string;
  };
};

function diagnosticRules(diagnostics: GraphDiagnostic[]) {
  return [...new Set(diagnostics.map((d) => d.ruleId))].slice(0, GRAPH_BUILDER_LIMITS.maxDiagnostics);
}

type PolicyTraceEntry = {
  phase: GraphBuilderPolicyPhase;
  revision: number;
  context: GraphBuilderPolicyTurn['contextMode'];
  issues: string[];
  usage: GraphBuilderPolicyUsage;
  durationMs?: number;
  decision?: GraphBuilderDecision['type'];
  reads?: { type: GraphBuilderReadRequest['type']; status?: GraphBuilderReadResult['status'] }[];
  edit?: GraphBuilderDocumentPatchResult['disposition'];
  validation?: 'passed' | 'failed';
  behavior?: GraphBuilderExampleCheck['status'];
  error?: 'invalid-decision' | 'budget-exhausted' | 'provider-failure' | 'aborted';
};

export class GraphBuilderSessionController {
  readonly #options: GraphBuilderSessionControllerOptions;
  readonly #limits: GraphBuilderSessionLimits;
  readonly #request: string;
  readonly #sessionId: string;
  readonly #startedAt = Date.now();
  #endedAt?: number;
  #hardDeadlineAt: number;
  #reviewStartedAt?: number;
  #abortController = new AbortController();
  readonly #listeners = new Set<(state: GraphBuilderSessionViewState) => void>();
  readonly #usedResumeTokens = new Map<string, string>();
  readonly #trace: PolicyTraceEntry[] = [];
  #budgetBlocked = false;
  #deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  #inactivityTimer: ReturnType<typeof setTimeout> | undefined;
  #clarificationTimer: ReturnType<typeof setTimeout> | undefined;
  #queue: Promise<void> = Promise.resolve();
  #state: GraphBuilderSessionViewState;
  #terminal = false;
  readonly #progress = new SessionProgress();
  #refinement?: PreviewCheckpoint;
  #undo?: PreviewCheckpoint;
  #failedExamples?: { revision: number; check: Extract<GraphBuilderExampleCheck, { status: 'failed' }> };
  #transcript: GraphBuilderTranscriptItem[] = [];
  #diagnostics: GraphDiagnostic[] = [];

  constructor(options: GraphBuilderSessionControllerOptions) {
    this.#options = options;
    this.#diagnostics = [...(options.initialDiagnostics ?? [])];
    this.#limits = validateSessionLimits({
      ...DEFAULT_GRAPH_BUILDER_SESSION_LIMITS,
      ...options.limits,
    });
    this.#hardDeadlineAt = this.#startedAt + this.#limits.maxWallTimeMs;
    this.#request = options.request.trim();
    const sessionId = options.sessionId ?? newId();
    if (
      typeof sessionId !== 'string' ||
      sessionId.length === 0 ||
      sessionId.length > GRAPH_BUILDER_LIMITS.maxIdentifierLength ||
      sessionId.trim() !== sessionId
    ) {
      throw new Error(
        `Graph Builder session IDs must contain between 1 and ${GRAPH_BUILDER_LIMITS.maxIdentifierLength.toString(10)} characters without surrounding whitespace.`,
      );
    }
    this.#sessionId = sessionId;
    this.#state = { status: 'created', sessionId: this.#sessionId };
  }

  get sessionId(): string {
    return this.#sessionId;
  }

  /** Only expose user-visible exchanges. Reads, patches and model instructions stay private. */
  getConversation(): GraphBuilderMessage[] {
    const messages: GraphBuilderMessage[] = [{ role: 'user', text: this.#request }];
    for (const item of this.#transcript) {
      if (item.type === 'decision' && item.decision.type === 'clarify')
        messages.push({ role: 'assistant', text: item.decision.question });
      if (item.type === 'clarification-answer') messages.push({ role: 'user', text: item.answer });
      if (item.type === 'refinement')
        messages.push(
          { role: 'assistant', text: item.previousSummary, draftRevision: item.draftRevision },
          { role: 'user', text: item.request },
        );
    }
    if (this.#state.status === 'ready-for-preview' || this.#state.status === 'committing') {
      messages.push({
        role: 'assistant',
        text: this.#state.preview.summary,
        draftRevision: this.#state.preview.draftRevision,
      });
    }
    return messages;
  }

  // One bounded entry per attempt. Keep request bodies, model text, examples
  // and the contents of reads out of exportable diagnostics.
  getTrace() {
    return {
      sessionId: this.#sessionId,
      policy: this.#options.policyVersion,
      status: this.#state.status,
      durationMs: this.#elapsedMs(),
      failure:
        'result' in this.#state && this.#state.result.status === 'failed' ? this.#state.result.failure.code : undefined,
      repairAttempts: this.#progress.repairs,
      usage: policyUsageTotals(this.#trace).measured,
      attempts: structuredClone(this.#trace),
    };
  }

  getPolicyDiagnostics(): GraphDiagnostic[] {
    return policyDiagnostics(this.#diagnostics, this.#options.kernel);
  }

  getState(): GraphBuilderSessionViewState {
    return cloneDeep(this.#state);
  }

  subscribe(listener: (state: GraphBuilderSessionViewState) => void): () => void {
    this.#listeners.add(listener);
    try {
      listener(this.getState());
    } catch {
      // UI observers do not own the session, including the initial snapshot.
    }
    return () => this.#listeners.delete(listener);
  }

  start(): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#state.status !== 'created') {
        return;
      }
      if (!this.#request) {
        this.#fail('invalid-request', 'Enter a graph-building request.');
        return;
      }
      if (this.#request.length > GRAPH_BUILDER_LIMITS.maxStringLength) {
        this.#fail(
          'invalid-request',
          `Graph-building requests are limited to ${GRAPH_BUILDER_LIMITS.maxStringLength.toString(10)} characters.`,
        );
        return;
      }
      this.#startDeadlineTimer();
      this.#touchInactivityTimer();
      await this.#runPolicyLoop('gathering-context');
    });
  }

  resume(resumeToken: string, answer: string): Promise<void> {
    const question = this.#state;
    return this.#enqueue(async () => {
      // Cancellation or expiry may have restored a preview while this answer was queued.
      if (question !== this.#state) return;
      const trimmedAnswer = answer.trim();
      const previousAnswer = this.#usedResumeTokens.get(resumeToken);
      if (previousAnswer !== undefined) {
        if (previousAnswer === trimmedAnswer) {
          return;
        }
        this.#fail('invalid-resume', 'A clarification token was reused with different content.');
        return;
      }
      if (question.status !== 'awaiting-user' || question.resumeToken !== resumeToken) {
        this.#fail('invalid-resume', 'This clarification request is no longer active.');
        return;
      }
      if (Date.now() >= question.expiresAt) {
        this.#expire();
        return;
      }
      if (!trimmedAnswer) {
        this.#fail('invalid-resume', 'A clarification answer is required.');
        return;
      }
      if (trimmedAnswer.length > GRAPH_BUILDER_LIMITS.maxStringLength) {
        this.#fail(
          'invalid-resume',
          `Clarification answers are limited to ${GRAPH_BUILDER_LIMITS.maxStringLength.toString(10)} characters.`,
        );
        return;
      }
      this.#clearClarificationTimer();
      this.#usedResumeTokens.set(resumeToken, trimmedAnswer);
      this.#transcript.push({
        type: 'clarification-answer',
        turnId: question.turnId,
        draftRevision: this.#options.kernel.getDraftRevision(),
        answer: trimmedAnswer,
      });
      this.#touchInactivityTimer();
      await this.#runPolicyLoop('editing');
    });
  }

  refine(input: string, previewId?: string): Promise<void> {
    const reviewed = this.#state;
    const request = input.trim();
    return this.#enqueue(async () => {
      if (reviewed.status !== 'ready-for-preview' || this.#state !== reviewed || !reviewed.preview.canRefine) return;
      if (previewId !== undefined && reviewed.preview.previewId !== previewId) return;
      if (!request || request.length > GRAPH_BUILDER_LIMITS.maxStringLength) return;
      if (!this.#recheckIdentity(reviewed.preview)) return;
      const draftRevision = reviewed.preview.draftRevision;
      if (draftRevision !== this.#options.kernel.getDraftRevision()) {
        this.#fail('stale-preview', 'The draft changed after verification. Generate a fresh preview.');
        return;
      }
      if (this.#abortController.signal.aborted) this.#abortController = new AbortController();
      const checkpoint = this.#options.kernel.checkpoint();
      const transcriptLength = this.#transcript.length;
      const failedExamples = this.#failedExamples;
      this.#refinement = {
        preview: reviewed.preview,
        accept: checkpoint.accept,
        restore: () => {
          checkpoint.restore();
          this.#transcript.length = transcriptLength;
          this.#failedExamples = failedExamples;
          this.#clearClarificationTimer();
        },
      };
      this.#transcript.push({
        type: 'refinement',
        turnId: toBoundedGraphBuilderIdentifier(`${this.#sessionId}:refine:${this.#trace.length}`),
        draftRevision,
        previousSummary: reviewed.preview.summary,
        request,
      });
      this.#endReview();
      this.#startDeadlineTimer();
      await this.#runPolicyLoop('editing');
    });
  }

  #endReview() {
    // Only review time is free. Restoring a draft never restores budget.
    if (this.#reviewStartedAt !== undefined) this.#hardDeadlineAt += Math.max(0, Date.now() - this.#reviewStartedAt);
    this.#reviewStartedAt = undefined;
  }

  undoLastEdit(previewId: string): Promise<void> {
    const reviewed = this.#state;
    return this.#enqueue(async () => {
      if (
        reviewed.status !== 'ready-for-preview' ||
        this.#state !== reviewed ||
        reviewed.preview.previewId !== previewId ||
        !this.#undo
      )
        return;
      if (
        reviewed.preview.draftRevision !== this.#options.kernel.getDraftRevision() ||
        !this.#recheckIdentity(reviewed.preview)
      )
        return;
      this.#endReview();
      const previous = this.#undo;
      this.#undo = undefined;
      previous.restore();
      this.#showPreview({ ...previous.preview, lastEdit: undefined }, 'Last AI edit undone.');
    });
  }

  apply(approval?: { previewId: string; acceptUnverifiedRevision?: number }): Promise<void> {
    // Bind the click to this exact preview. A queued refinement can produce
    // another preview before this operation runs, even at the same revision.
    const reviewed = this.#state;
    return this.#enqueue(async () => {
      if (this.#state !== reviewed || this.#state.status !== 'ready-for-preview') {
        return;
      }
      const preview = this.#state.preview;
      if (approval && approval.previewId !== preview.previewId) return;
      if (preview.examples?.status === 'unsupported' && approval?.acceptUnverifiedRevision !== preview.draftRevision)
        return;
      if (preview.draftRevision !== this.#options.kernel.getDraftRevision()) {
        this.#fail('stale-preview', 'The draft changed after verification. Generate a fresh preview.');
        return;
      }
      if (!this.#recheckIdentity(preview)) {
        return;
      }
      this.#setState({ status: 'committing', sessionId: this.#sessionId, preview });
      let outcome: GraphBuilderCommitOutcome;
      try {
        outcome = this.#options.commit({
          draft: this.#options.kernel.getDraft(),
          draftRevision: this.#options.kernel.getDraftRevision(),
          summary: preview.summary,
        });
      } catch (error) {
        this.#fail('commit-failed', 'Rivet could not publish the prepared graph change.', preview, error);
        return;
      }
      if (outcome.status === 'committed') {
        this.#terminate({
          status: 'committed',
          base: toPortableBaseIdentity(this.#options.base),
          draftRevision: outcome.draftRevision,
          summary: outcome.summary,
        });
      } else if (outcome.status === 'conflicted') {
        this.#terminate(
          {
            status: 'conflicted',
            base: toPortableBaseIdentity(this.#options.base),
            currentFingerprint: outcome.currentFingerprint,
          },
          preview,
        );
      } else if (outcome.status === 'ineligible') {
        this.#fail('commit-ineligible', outcome.reason, preview);
      } else {
        this.#fail('commit-protocol-error', outcome.reason, preview);
      }
    });
  }

  discard(): Promise<void> {
    if (this.#terminal || this.#state.status === 'committing') {
      return Promise.resolve();
    }
    this.#abortController.abort('Graph Builder draft discarded');
    this.#terminate({
      status: 'discarded',
      ...(this.#state.status === 'ready-for-preview' ? { summary: this.#state.preview.summary } : {}),
    });
    return Promise.resolve();
  }

  cancel(): Promise<void> {
    if (this.#terminal || this.#state.status === 'committing') {
      return Promise.resolve();
    }
    this.#abortController.abort('Graph Builder canceled');
    this.#terminate({ status: 'canceled' });
    return Promise.resolve();
  }

  #prepareTurn(phase: GraphBuilderPolicyPhase, results: GraphBuilderReadResult[]) {
    if (!this.#checkHardDeadline()) return;
    if (!this.#hasPolicyBudget()) {
      this.#terminate({ status: 'budget-exhausted', diagnostics: this.#diagnostics });
      return;
    }
    if (!this.#recheckIdentity()) return;

    const nextPolicyAttempt = this.#trace.length + 1;
    const turnId = toBoundedGraphBuilderIdentifier(`${this.#sessionId}:turn:${nextPolicyAttempt}`);
    const attemptId = toBoundedGraphBuilderIdentifier(`${turnId}:attempt:${nextPolicyAttempt}`);
    const draftRevision = this.#options.kernel.getDraftRevision();
    let workspace: VirtualGraphPolicyWorkspaceContext;
    try {
      workspace = this.#options.buildWorkspaceContext();
    } catch (error) {
      this.#fail(
        'projection-failed',
        'Graph Builder could not safely project the current virtual workspace.',
        undefined,
        error,
      );
      return;
    }
    const turn = preparePolicyTurn(
      {
        protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
        policyVersion: this.#options.policyVersion,
        sessionId: this.#sessionId,
        turnId,
        attemptId,
        phase,
        userRequest: this.#request,
        draftRevision,
        workspace,
        diagnostics: this.#progress.turnDiagnostics(
          this.getPolicyDiagnostics(),
          this.#options.base.validationRulesVersion,
        ),
        remainingBudget: this.#remainingBudget(nextPolicyAttempt),
      },
      this.#transcript,
      results,
      this.#limits,
    );
    if (!turn) {
      this.#terminate({
        status: 'budget-exhausted',
        diagnostics: this.#diagnostics,
      });
      return;
    }
    return turn;
  }

  async #requestDecision(
    turn: GraphBuilderPolicyTurn,
    trace: PolicyTraceEntry,
  ): Promise<GraphBuilderDecision | 'repairing' | undefined> {
    const started = Date.now();
    let execution: GraphBuilderPolicyExecutionResult;
    try {
      this.#touchInactivityTimer();
      const { signal } = this.#abortController;
      execution = await waitForGraphBuilderTask(
        this.#options.executePolicy(
          turn,
          signal,
          () => {
            if (!signal.aborted) this.#touchInactivityTimer();
          },
          (reservation) => {
            // A canceled refinement can restore a preview before the provider
            // finishes. Keep this allowance until we have the actual usage.
            if (signal.aborted || trace.durationMs !== undefined) return;
            trace.usage = parsePolicyUsage({ completeness: 'unavailable', reservation }) ?? trace.usage;
          },
        ),
        signal,
      );
    } catch (error) {
      trace.durationMs = Math.max(0, Date.now() - started);
      const code = readPolicyField(error, 'code');
      trace.error = this.#abortController.signal.aborted
        ? 'aborted'
        : code === 'budget-exhausted' || code === 'invalid-decision'
          ? code
          : 'provider-failure';
      if (trace.error === 'aborted') return;
      trace.usage = parsePolicyUsage(readPolicyField(error, 'usage'), trace.usage.reservation) ?? trace.usage;
      if (!this.#canProcessResponse()) return;
      if (code === 'budget-exhausted') {
        this.#budgetBlocked = true;
        this.#terminate({ status: 'budget-exhausted', diagnostics: this.#diagnostics });
        return;
      }
      if (code === 'invalid-decision') {
        this.#recordInvalidDecision(readPolicyField(error, 'cause'));
        return 'repairing';
      }
      this.#fail(
        'policy-failed',
        'The selected AI provider could not produce a Graph Builder decision.',
        undefined,
        error,
      );
      return;
    }

    this.#touchInactivityTimer();
    const usage = parsePolicyUsage(readPolicyField(execution, 'usage'), trace.usage.reservation);
    trace.durationMs = Math.max(0, Date.now() - started);
    if (usage) trace.usage = usage;
    if (!this.#canProcessResponse()) return;
    if (!usage) {
      this.#fail('invalid-policy-usage', 'The AI provider returned invalid Graph Builder accounting data.');
      return;
    }
    if (!this.#acceptExecutionCorrelation(execution, turn)) return;
    try {
      const decision = parseGraphBuilderDecision(readPolicyField(execution, 'decision'));
      trace.decision = decision.type;
      return decision;
    } catch (error) {
      trace.error = 'invalid-decision';
      this.#recordInvalidDecision(error);
      return 'repairing';
    }
  }

  async #runPolicyLoop(initialPhase: GraphBuilderPolicyPhase): Promise<void> {
    let phase = initialPhase;
    let pending: { turnId: string; results: GraphBuilderReadResult[]; trace: PolicyTraceEntry } | undefined;
    let progress: string | undefined;
    this.#progress.resetReads();

    while (!this.#terminal && !this.#abortController.signal.aborted) {
      const turn = this.#prepareTurn(phase, pending?.results ?? []);
      if (!turn || !this.#checkHardDeadline()) return;
      const { turnId, draftRevision } = turn;
      if (pending) {
        for (const result of turn.contextResults) {
          pending.trace.reads![result.requestIndex]!.status = result.status;
          this.#transcript.push({
            type: 'read-result',
            turnId: pending.turnId,
            draftRevision,
            result: cloneDeep(result),
          });
        }
        pending = undefined;
      }
      const trace: PolicyTraceEntry = {
        phase,
        revision: draftRevision,
        context: turn.contextMode,
        issues: [],
        usage: { completeness: 'unavailable' },
      };
      this.#setState({
        status: phase,
        sessionId: this.#sessionId,
        policyAttempts: this.#trace.length + 1,
        progress: progress ?? progressForPhase(phase),
      });

      if (this.#terminal || this.#abortController.signal.aborted || !this.#checkHardDeadline()) return;
      this.#trace.push(trace);
      const decision = await this.#requestDecision(turn, trace);
      if (
        !decision ||
        this.#terminal ||
        this.#abortController.signal.aborted ||
        !this.#checkHardDeadline() ||
        !this.#recheckIdentity()
      )
        return;
      progress = undefined;
      if (decision === 'repairing') {
        if (!this.#consumeRepairAttempt()) return;
        phase = 'repairing';
        continue;
      }
      const item = { type: 'decision' as const, turnId, draftRevision, decision };
      // The draft already describes accepted edits. Retain just the last rejected
      // composition for repair, subject to the ordinary transcript budget.
      if ('baseRevision' in decision) {
        const prior = this.#transcript.findIndex(
          (entry) => entry.type === 'decision' && 'baseRevision' in entry.decision,
        );
        if (prior >= 0) this.#transcript[prior] = compactTranscriptItem(this.#transcript[prior]!);
      }
      const decisionIndex = this.#transcript.length;
      this.#transcript.push('baseRevision' in decision ? compactTranscriptItem(item) : item);

      if (decision.type === 'request-context') {
        const results = await this.#executeReadBatch(decision.requests, turn);
        trace.reads = decision.requests.map(({ type }, i) => ({ type, status: results?.[i]?.status }));
        if (!results) {
          return;
        }
        if (this.#progress.readsStalled(decision.requests, results)) {
          this.#fail('context-stalled', 'The model kept requesting the same information without making progress.');
          return;
        }
        pending = { turnId, results, trace };
        phase = 'gathering-context';
        continue;
      }

      if ('baseRevision' in decision) {
        this.#progress.resetReads();
        if (
          decision.type === 'replace-document' &&
          decision.baseRevision === draftRevision &&
          !canReplaceDocument(turn, decision.path)
        ) {
          this.#recordPolicyRepairDiagnostic(
            'replacement-requires-complete-document',
            `The complete current ${decision.path} must be visible in this turn. Use compose or an exact patch for large documents. Otherwise read the missing pages.`,
          );
          if (!this.#consumeRepairAttempt()) {
            return;
          }
          phase = 'repairing';
          continue;
        }
        let result: GraphBuilderDocumentPatchResult;
        try {
          result = parseGraphBuilderDocumentPatchResult(this.#applyEdit(turnId, decision));
        } catch (error) {
          this.#fail('patch-protocol-error', 'The proposed virtual-document patch was invalid.', undefined, error);
          return;
        }
        this.#recordEditResult(turnId, result);
        const freshResult = result.disposition === 'replayed' ? result.original : result;
        trace.edit = freshResult.disposition;
        this.#diagnostics = freshResult.diagnostics;
        trace.issues = diagnosticRules(this.#diagnostics);

        if (freshResult.disposition === 'rejected') {
          if ((decision.type === 'compose' || decision.type === 'repair-compose') && portableByteLength(item) <= 8192)
            this.#transcript[decisionIndex] = item;
          if (!this.#consumeRepairAttempt()) {
            return;
          }
          phase = 'repairing';
          continue;
        }

        if (freshResult.disposition === 'no-op' && !('complete' in decision && decision.complete)) {
          this.#recordPolicyRepairDiagnostic(
            'no-progress',
            'This edit did not change the draft. Finish the task or try a different edit.',
          );
          if (!this.#consumeRepairAttempt()) return;
          phase = 'repairing';
          continue;
        }

        if (freshResult.disposition === 'applied') {
          this.#progress.acceptedEdit();
          const changes = freshResult.delta.graphDeltas;
          const verb =
            decision.type === 'create-graphs'
              ? 'Created'
              : decision.type === 'discard-created-graphs'
                ? 'Discarded'
                : 'Updated';
          if (changes[0]?.graphName)
            progress =
              verb +
              ' ' +
              (changes.length === 1 ? changes[0].graphName : changes.length + ' graphs') +
              '. Reviewing draft…';
        }

        if (!('complete' in decision && decision.complete)) {
          phase = 'reviewing';
          continue;
        }
      }

      if (decision.type === 'ready' || 'baseRevision' in decision) {
        if (!this.#options.kernel.hasDraftChanges()) {
          if (this.#refinement) {
            this.#terminate({
              status: 'no-change',
              base: toPortableBaseIdentity(this.#options.base),
              summary: 'The draft matches the original project.',
            });
            return;
          }
          this.#recordPolicyRepairDiagnostic(
            'ready-without-draft-changes',
            'The policy reported readiness, but the accepted draft matches the captured base.',
          );
          if (!this.#consumeRepairAttempt()) {
            return;
          }
          phase = 'repairing';
          continue;
        }
        if ((await this.#tryEnterPreview()) === 'finished') return;
        phase = 'repairing';
        continue;
      }

      if (decision.type === 'no-change') {
        if (
          this.#refinement &&
          (this.#refinement.preview.draftRevision === draftRevision || !this.#options.kernel.getLastEditGraphs().length)
        ) {
          return this.#restoreRefinement(this.#refinement);
        }
        if (this.#options.kernel.hasDraftChanges()) {
          this.#recordPolicyRepairDiagnostic(
            'no-change-with-draft-changes',
            'The policy reported no change while the private draft still differs from the captured base.',
          );
          if (!this.#consumeRepairAttempt()) {
            return;
          }
          phase = 'repairing';
          continue;
        }
        if (!this.#checkHardDeadline()) {
          return;
        }
        this.#terminate({
          status: 'no-change',
          base: toPortableBaseIdentity(this.#options.base),
          summary: decision.summary,
        });
        return;
      }

      if (decision.type === 'clarify') {
        if (!this.#checkHardDeadline()) {
          return;
        }
        if (!this.#recheckIdentity()) {
          return;
        }
        const expiresAt = Math.min(Date.now() + this.#limits.clarificationTtlMs, this.#hardDeadlineAt);
        this.#clearInactivityTimer();
        this.#startClarificationTimer(expiresAt);
        this.#setState({
          status: 'awaiting-user',
          refining: !!this.#refinement,
          sessionId: this.#sessionId,
          turnId,
          question: decision.question,
          resumeToken: newId(),
          expiresAt,
        });
        return;
      }

      if (!this.#checkHardDeadline()) {
        return;
      }
      this.#terminate({
        status: 'cannot-complete',
        code: decision.reasonCode,
        reason: decision.reason,
      });
      return;
    }
  }

  async #executeReadBatch(
    requests: GraphBuilderReadRequest[],
    turn: GraphBuilderPolicyTurn,
  ): Promise<GraphBuilderReadResult[] | undefined> {
    const { draftRevision, turnId } = turn;
    const { signal } = this.#abortController;
    const draft = this.#options.kernel.getDraft();
    const batch = new AbortController();
    const abortSignal = AbortSignal.any([signal, batch.signal]);
    const reads = requests.map(async (request, requestIndex): Promise<GraphBuilderReadResult> => {
      const requestId = createReadRequestId(turnId, requestIndex);
      const correlation = { requestId, requestIndex, observedDraftRevision: draftRevision };
      let raw: GraphBuilderReadResult;
      try {
        raw = await this.#options.read(request, { ...correlation, draft, abortSignal });
      } catch {
        // A recoverable failure in one tool should not discard its siblings.
        return {
          ...correlation,
          status: 'failed',
          error: { code: 'read-failed', message: 'The requested Graph Builder context could not be read.' },
        };
      }
      return parseGraphBuilderReadResult(raw);
    });
    let results: GraphBuilderReadResult[];
    try {
      results = await waitForGraphBuilderTask(Promise.all(reads), signal);
    } catch {
      if (signal.aborted || this.#terminal) return;
      batch.abort();
      this.#fail('invalid-read-result', 'Graph Builder received an invalid context result.');
      return;
    }
    if (signal.aborted || this.#terminal || !this.#checkHardDeadline() || !this.#recheckIdentity()) return;
    this.#touchInactivityTimer();
    for (const [index, result] of results.entries()) {
      if (
        result.observedDraftRevision !== draftRevision ||
        result.requestIndex !== index ||
        result.requestId !== createReadRequestId(turnId, index)
      ) {
        this.#fail('mismatched-read-result', 'Graph Builder received an incorrectly correlated context result.');
        return;
      }
    }
    return results;
  }

  // The workspace owns revision checks and idempotency for every kind of edit.
  // Keeping a second copy of all replacement documents here would defeat compaction.
  #applyEdit(turnId: string, decision: Extract<GraphBuilderDecision, { baseRevision: number }>) {
    const kernel = this.#options.kernel;
    const patchId = toBoundedGraphBuilderIdentifier(turnId + ':patch');
    const expectedDraftRevision = decision.baseRevision;
    switch (decision.type) {
      case 'compose':
      case 'repair-compose':
        return kernel.compose(patchId, decision);
      case 'apply-patch':
        return kernel.applyDocumentPatch({ patchId, expectedDraftRevision, unifiedDiff: decision.unifiedDiff });
      case 'replace-document':
        return kernel.replaceDocument({
          patchId,
          expectedDraftRevision,
          path: decision.path,
          contents: decision.content,
        });
      case 'create-graphs':
      case 'discard-created-graphs':
        return kernel.editHelpers(patchId, decision);
    }
  }

  #recordEditResult(turnId: string, result: GraphBuilderDocumentPatchResult) {
    const draftRevision = result.disposition === 'replayed' ? result.original.draftRevision : result.draftRevision;
    this.#transcript.push(compactTranscriptItem({ type: 'patch-result', turnId, draftRevision, result }));
  }

  async #checkDraft() {
    // The policy result was just checked synchronously. A fresh identity
    // check follows verification before the preview can be published.
    const draftRevision = this.#options.kernel.getDraftRevision();
    const draft = this.#options.kernel.getDraft();
    let validation: GraphValidationResult;
    let valid: boolean;
    let examples: GraphBuilderExampleCheck | undefined;
    try {
      validation = parseGraphValidationResult(this.#options.validateDraft(draft));
      valid = validation.completeness === 'complete' && !validation.blockingDiagnosticKeys.length;
      if (valid && this.#options.verifyExamples && this.#checkHardDeadline()) {
        const signal = this.#abortController.signal;
        examples = await waitForGraphBuilderTask(this.#options.verifyExamples(draft, signal), signal);
      }
    } catch (error) {
      if (this.#terminal || this.#abortController.signal.aborted) return;
      this.#fail('validation-failed', 'Graph Builder could not validate the prepared draft.', undefined, error);
      return;
    }
    if (
      this.#terminal ||
      this.#abortController.signal.aborted ||
      !this.#checkHardDeadline() ||
      !this.#recheckIdentity()
    )
      return;
    if (draftRevision !== this.#options.kernel.getDraftRevision()) {
      this.#fail('stale-verification', 'The draft changed during verification. Generate a fresh preview.');
      return;
    }
    return { draftRevision, validation, examples, valid };
  }

  async #tryEnterPreview(): Promise<'finished' | 'repairing'> {
    const checked = await this.#checkDraft();
    // Cancel can restore the previous revision between verification and this continuation.
    if (!checked || this.#terminal || this.#abortController.signal.aborted) return 'finished';
    const { draftRevision, validation, examples } = checked;
    const trace = this.#trace.at(-1)!;
    trace.validation = checked.valid ? 'passed' : 'failed';
    trace.behavior = examples?.status;
    trace.issues = diagnosticRules(
      examples?.status === 'failed' ? [...examples.diagnostics, ...validation.diagnostics] : validation.diagnostics,
    );
    this.#diagnostics = validation.diagnostics;
    if (examples?.status === 'passed') this.#failedExamples = undefined;
    if (examples?.status === 'failed') this.#failedExamples = { revision: draftRevision, check: examples };
    if (examples?.status === 'failed' || !checked.valid) {
      if (examples?.status === 'failed')
        this.#diagnostics = [...examples.diagnostics, ...this.#diagnostics].slice(
          0,
          GRAPH_BUILDER_LIMITS.maxArrayItems,
        );
      if (this.#progress.verificationStalled(this.#diagnostics)) {
        this.#fail('repair-stalled', 'The same verification checks failed three times. No changes were applied.');
        return 'finished';
      }
      return this.#consumeRepairAttempt() ? 'repairing' : 'finished';
    }
    // An edit can add a node outside the local runner's allowlist. Preserve
    // earlier evidence without claiming that the new revision was tested.
    if (this.#failedExamples) {
      const {
        revision,
        check: { diagnostics },
      } = this.#failedExamples;
      this.#diagnostics = [
        ...diagnostics.map((d) => ({
          ...d,
          severity: 'warning' as const,
          verification: 'unverified' as const,
          message: ('Failed on revision ' + revision + ' and could not be retested. ' + d.message).slice(
            0,
            GRAPH_BUILDER_LIMITS.maxDiagnosticMessageLength,
          ),
        })),
        ...this.#diagnostics,
      ].slice(0, GRAPH_BUILDER_LIMITS.maxArrayItems);
    }
    const graphs = this.#refinement && this.#options.kernel.getLastEditGraphs();
    const lastEdit = this.#refinement &&
      graphs && {
        fromRevision: this.#refinement.preview.draftRevision,
        graphs,
        notice: this.#options.kernel.getEditNotice(
          graphs.map((g) => g.graphId),
          true,
        ),
      };
    if (this.#refinement && lastEdit && (lastEdit.fromRevision === draftRevision || !lastEdit.graphs.length)) {
      this.#restoreRefinement(this.#refinement);
      return 'finished';
    }
    const delta = this.#options.kernel.getProjectDraftDelta();
    this.#showPreview({
      lastEdit,
      ...(this.#failedExamples && { unresolvedExampleRevision: this.#failedExamples.revision }),
      delta,
      diagnostics: this.#diagnostics,
      draftRevision,
      examples: examples ?? { status: 'no-examples' },
      summary: [
        deterministicSummary(delta),
        this.#options.kernel.getEditNotice(delta.graphDeltas.map((g) => g.graphId as GraphId)),
      ]
        .filter(Boolean)
        .join(' '),
    });
    return 'finished';
  }

  #restoreRefinement(checkpoint: PreviewCheckpoint, issue?: string) {
    this.#refinement = undefined;
    checkpoint.restore();
    this.#showPreview(checkpoint.preview, issue);
  }

  #showPreview(verified: Omit<GraphBuilderPreview, 'previewId'>, refinementIssue?: string) {
    if (this.#terminal || (!refinementIssue && !this.#checkHardDeadline()) || !this.#recheckIdentity()) return;
    const preview = { ...verified, previewId: newId() };
    if (preview.draftRevision !== this.#options.kernel.getDraftRevision()) {
      this.#fail('stale-verification', 'The draft changed after verification. Generate a fresh preview.');
      return;
    }
    if (this.#refinement) {
      this.#refinement.accept();
      this.#undo = this.#refinement;
      this.#refinement = undefined;
    }
    this.#diagnostics = preview.diagnostics;
    this.#progress.reviewed();
    preview.canRefine = Date.now() < this.#hardDeadlineAt && this.#hasPolicyBudget();
    // Automated work is complete. Preview review is user-paced and therefore
    // is not bounded by provider/read inactivity or the active-work deadline.
    this.#clearInactivityTimer();
    this.#clearDeadlineTimer();
    this.#reviewStartedAt = Date.now();
    this.#setState({ status: 'ready-for-preview', sessionId: this.#sessionId, preview, refinementIssue });
  }

  #acceptExecutionCorrelation(execution: GraphBuilderPolicyExecutionResult, turn: GraphBuilderPolicyTurn): boolean {
    if (
      readPolicyField(execution, 'protocolVersion') !== GRAPH_BUILDER_PROTOCOL_VERSION ||
      readPolicyField(execution, 'policyVersion') !== turn.policyVersion ||
      readPolicyField(execution, 'sessionId') !== this.#sessionId ||
      readPolicyField(execution, 'turnId') !== turn.turnId ||
      readPolicyField(execution, 'attemptId') !== turn.attemptId
    ) {
      this.#fail('stale-policy-result', 'Graph Builder received a stale or mismatched policy result.');
      return false;
    }
    return true;
  }

  #recheckIdentity(retainedPreview?: GraphBuilderPreview): boolean {
    let identity: ReturnType<GraphBuilderSessionControllerOptions['verifyIdentity']>;
    try {
      identity = this.#options.verifyIdentity();
    } catch (error) {
      this.#fail(
        'identity-check-failed',
        'Rivet could not verify that the project is unchanged.',
        retainedPreview,
        error,
      );
      return false;
    }
    if (identity.matches) {
      return true;
    }
    this.#terminate(
      {
        status: 'conflicted',
        base: toPortableBaseIdentity(this.#options.base),
        currentFingerprint: identity.currentFingerprint,
      },
      retainedPreview,
    );
    return false;
  }

  #checkHardDeadline(): boolean {
    if (Date.now() >= this.#hardDeadlineAt) {
      this.#expire();
      return false;
    }
    return true;
  }

  #remainingBudget(policyAttempts = this.#trace.length): GraphBuilderRemainingBudget {
    const { charged, costUnknown } = policyUsageTotals(this.#trace);
    return {
      ...(costUnknown && { costUnknown }),
      policyAttempts: Math.max(0, this.#limits.maxPolicyAttempts - policyAttempts),
      repairAttempts: Math.max(0, this.#limits.maxRepairAttempts - this.#progress.consecutiveRepairs),
      milliseconds: Math.min(this.#limits.maxWallTimeMs, Math.max(0, this.#hardDeadlineAt - Date.now())),
      inputTokens: Math.max(0, this.#limits.maxInputTokens - charged.inputTokens),
      outputTokens: Math.max(0, this.#limits.maxOutputTokens - charged.outputTokens),
      costUsd: Math.max(0, this.#limits.maxCostUsd - charged.costUsd),
    };
  }

  #canProcessResponse(): boolean {
    if (this.#terminal || this.#abortController.signal.aborted) return false;
    const { measured } = policyUsageTotals(this.#trace);
    if (
      (measured.inputTokens ?? 0) > this.#limits.maxInputTokens ||
      (measured.outputTokens ?? 0) > this.#limits.maxOutputTokens ||
      (measured.costUsd ?? 0) > this.#limits.maxCostUsd
    ) {
      this.#terminate({ status: 'budget-exhausted', diagnostics: this.#diagnostics });
      return false;
    }
    return this.#checkHardDeadline();
  }

  // Use the same limits when offering a refinement and before dispatching it.
  // The last allowed repair can still succeed when no further retries remain.
  #hasPolicyBudget(): boolean {
    const { policyAttempts, inputTokens, outputTokens, costUsd } = this.#remainingBudget();
    return !this.#budgetBlocked && policyAttempts > 0 && inputTokens > 0 && outputTokens > 0 && costUsd > 0;
  }

  #startDeadlineTimer(): void {
    if (this.#deadlineTimer || this.#terminal) {
      return;
    }
    this.#deadlineTimer = setTimeout(
      () => {
        this.#expire();
      },
      Math.max(0, this.#hardDeadlineAt - Date.now()),
    );
    unrefTimer(this.#deadlineTimer);
  }

  #clearDeadlineTimer(): void {
    if (this.#deadlineTimer) {
      clearTimeout(this.#deadlineTimer);
      this.#deadlineTimer = undefined;
    }
  }

  #touchInactivityTimer(): void {
    if (
      this.#terminal ||
      this.#state.status === 'awaiting-user' ||
      this.#state.status === 'ready-for-preview' ||
      this.#state.status === 'committing'
    ) {
      return;
    }
    this.#clearInactivityTimer();
    this.#inactivityTimer = setTimeout(() => {
      this.#expire();
    }, this.#limits.maxInactivityMs);
    unrefTimer(this.#inactivityTimer);
  }

  #clearInactivityTimer(): void {
    if (this.#inactivityTimer) {
      clearTimeout(this.#inactivityTimer);
      this.#inactivityTimer = undefined;
    }
  }

  #startClarificationTimer(expiresAt: number): void {
    this.#clearClarificationTimer();
    this.#clarificationTimer = setTimeout(
      () => {
        if (!this.#terminal && this.#state.status === 'awaiting-user') {
          this.#expire();
        }
      },
      Math.max(0, expiresAt - Date.now()),
    );
    unrefTimer(this.#clarificationTimer);
  }

  #clearClarificationTimer(): void {
    if (this.#clarificationTimer) {
      clearTimeout(this.#clarificationTimer);
      this.#clarificationTimer = undefined;
    }
  }

  #expire(): void {
    this.#abortController.abort('Graph Builder session expired');
    this.#terminate({ status: 'expired' });
  }

  #fail(code: string, userMessage: string, retainedPreview?: GraphBuilderPreview, rawError?: unknown): void {
    this.#terminate(
      {
        status: 'failed',
        failure: {
          code,
          userMessage,
          ...(rawError instanceof Error ? { developerMessage: rawError.name } : {}),
        },
        diagnostics: this.#diagnostics,
      },
      retainedPreview,
    );
  }

  #terminate(result: GraphBuilderSessionResult, retainedPreview?: GraphBuilderPreview): void {
    if (this.#terminal) {
      return;
    }
    const pending = this.#trace.at(-1);
    if (pending && pending.durationMs === undefined && this.#abortController.signal.aborted) pending.error = 'aborted';
    const refinement = this.#refinement;
    this.#refinement = undefined;
    const issue = refinement && refinementFailure(result);
    if (refinement && issue) {
      this.#restoreRefinement(refinement, issue);
      return;
    }
    this.#terminal = true;
    this.#endedAt = Date.now();
    this.#undo = undefined;
    this.#clearDeadlineTimer();
    this.#clearInactivityTimer();
    this.#clearClarificationTimer();
    if (!this.#abortController.signal.aborted && result.status !== 'committed') {
      this.#abortController.abort(`Graph Builder terminal state: ${result.status}`);
    }
    const applied =
      result.status === 'committed' && this.#state.status === 'committing' ? this.#state.preview : undefined;
    const behavior = applied?.examples?.comparisons
      ? { revision: applied.draftRevision, check: applied.examples }
      : !retainedPreview &&
          this.#failedExamples?.check.comparisons &&
          ['failed', 'budget-exhausted', 'cannot-complete'].includes(result.status)
        ? this.#failedExamples
        : undefined;
    this.#setState({
      status: result.status,
      ...(behavior && { behavior }),
      sessionId: this.#sessionId,
      result,
      ...(retainedPreview ? { retainedPreview } : {}),
    } as GraphBuilderSessionViewState);
    this.#emitMetrics(result);
  }

  #emitMetrics(result: GraphBuilderSessionResult): void {
    const totals = policyUsageTotals(this.#trace).measured;
    try {
      (this.#options.metricsSink ?? NOOP_GRAPH_BUILDER_METRICS_SINK).record({
        protocolVersion: GRAPH_BUILDER_METRICS_VERSION,
        outcome: result.status,
        ...(result.status === 'failed' ? { failureCode: result.failure.code } : {}),
        durationMs: this.#elapsedMs(),
        policyAttempts: this.#trace.length,
        repairAttempts: this.#progress.repairs,
        inputTokens: totals.inputTokens,
        outputTokens: totals.outputTokens,
        costUsd: totals.costUsd,
        usageCompleteness: totals.completeness,
      });
    } catch {
      // Metrics are optional and must never affect a session outcome.
    }
  }

  #elapsedMs(): number {
    return Math.max(0, (this.#endedAt ?? Date.now()) - this.#startedAt);
  }

  #recordInvalidDecision(error: unknown): void {
    const { ruleId, message } = getGraphBuilderDecisionRepair(error);
    this.#recordPolicyRepairDiagnostic(ruleId, message);
  }

  #recordPolicyRepairDiagnostic(ruleId: string, message: string): void {
    this.#trace.at(-1)!.issues = [ruleId];
    const diagnostic: GraphDiagnostic = {
      // Each rejected decision supersedes the previous one. Keep unrelated draft diagnostics.
      diagnosticKey: 'policy-repair',
      ruleId,
      rulesVersion: this.#options.base.validationRulesVersion,
      severity: 'error',
      verification: 'verified',
      message,
    };
    this.#diagnostics = [
      ...this.#diagnostics.filter((entry) => entry.diagnosticKey !== diagnostic.diagnosticKey),
      diagnostic,
    ].slice(-GRAPH_BUILDER_LIMITS.maxDiagnostics);
  }

  #consumeRepairAttempt(): boolean {
    if (this.#progress.recordRepair(this.#limits.maxRepairAttempts)) return true;
    this.#terminate({
      status: 'budget-exhausted',
      diagnostics: this.#diagnostics,
    });
    return false;
  }

  #setState(state: GraphBuilderSessionViewState): void {
    this.#state = state;
    for (const listener of this.#listeners) {
      try {
        listener(this.getState());
      } catch {
        // UI observers do not own the session.
      }
    }
  }

  #enqueue(operation: () => Promise<void>): Promise<void> {
    const guardedOperation = async () => {
      try {
        await operation();
      } catch (error) {
        if (!this.#terminal) {
          this.#fail(
            'controller-failed',
            'Graph Builder stopped because of an internal controller error.',
            undefined,
            error,
          );
        }
      }
    };
    const scheduled = this.#queue.then(guardedOperation, guardedOperation);
    this.#queue = scheduled.catch(() => undefined);
    return scheduled;
  }
}

// Discard, conflicts and host integrity failures must never restore Apply.
function refinementFailure(result: GraphBuilderSessionResult): string | undefined {
  switch (result.status) {
    case 'failed':
      if (['policy-failed', 'context-stalled', 'repair-stalled'].includes(result.failure.code))
        return result.failure.userMessage;
      return;
    case 'cannot-complete':
      return result.reason || 'The model could not complete the requested change.';
    case 'canceled':
      return 'Refinement canceled.';
    case 'expired':
      return 'Refinement timed out.';
    case 'budget-exhausted':
      return 'Refinement reached the session limit.';
  }
}

function createReadRequestId(turnId: string, requestIndex: number): string {
  return toBoundedGraphBuilderIdentifier(`${turnId}:read:${requestIndex}`);
}

function deterministicSummary(delta: GraphBuilderProjectDraftDelta | undefined): string {
  if (!delta || delta.graphDeltas.length === 0) {
    return 'Prepared a validated graph change.';
  }
  const graphDeltas = delta.graphDeltas;
  const sum = (value: (graphDelta: GraphDraftDelta) => number) =>
    graphDeltas.reduce((total, graphDelta) => total + value(graphDelta), 0);
  const parts = [
    pluralize(
      sum((entry) => entry.addedNodeCount ?? entry.addedNodes.length),
      'node added',
      'nodes added',
    ),
    pluralize(
      sum((entry) => entry.updatedNodeCount ?? entry.updatedNodes.length),
      'node updated',
      'nodes updated',
    ),
    pluralize(
      sum((entry) => entry.removedNodeCount ?? entry.removedNodes.length),
      'node removed',
      'nodes removed',
    ),
    pluralize(
      sum((entry) => entry.addedConnectionCount ?? entry.addedConnections.length),
      'connection added',
      'connections added',
    ),
    pluralize(
      sum((entry) => entry.removedConnectionCount ?? entry.removedConnections.length),
      'connection removed',
      'connections removed',
    ),
  ].filter((part) => !part.startsWith('0 '));
  const graphs = pluralize(graphDeltas.length, 'graph', 'graphs');
  return parts.length ? `${parts.join(', ')} in ${graphs}.` : `${graphs} changed.`;
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function progressForPhase(phase: GraphBuilderPolicyPhase): string {
  switch (phase) {
    case 'gathering-context':
      return 'Inspecting the available graph-building context…';
    case 'editing':
      return 'Preparing a private graph draft…';
    case 'reviewing':
      return 'Checking the accepted draft against the complete request…';
    case 'repairing':
      return 'Repairing the private draft against Rivet validation…';
  }
}

function validateSessionLimits(limits: GraphBuilderSessionLimits): GraphBuilderSessionLimits {
  const maximumTimerDelayMs = 2_147_483_647;
  const strictlyPositive = new Set<keyof GraphBuilderSessionLimits>([
    'maxPolicyAttempts',
    'maxWallTimeMs',
    'maxInactivityMs',
    'maxTranscriptBytes',
    'maxPolicyTurnBytes',
    'clarificationTtlMs',
  ]);
  for (const [name, value] of Object.entries(limits)) {
    const key = name as keyof GraphBuilderSessionLimits;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      (strictlyPositive.has(key) && value === 0) ||
      (name === 'maxCostUsd' ? value > Number.MAX_SAFE_INTEGER : !Number.isSafeInteger(value))
    ) {
      throw new Error(`Invalid Graph Builder session limit "${name}".`);
    }
  }
  for (const timerLimit of ['maxWallTimeMs', 'maxInactivityMs', 'clarificationTtlMs'] as const) {
    if (limits[timerLimit] > maximumTimerDelayMs) {
      throw new Error(`Graph Builder session limit "${timerLimit}" exceeds the supported timer range.`);
    }
  }
  if (limits.maxTranscriptBytes > limits.maxPolicyTurnBytes) {
    throw new Error('Graph Builder transcript limit cannot exceed the complete policy-turn limit.');
  }
  if (limits.maxPolicyTurnBytes > GRAPH_BUILDER_LIMITS.maxPortableBytes) {
    throw new Error('Graph Builder policy-turn limit cannot exceed the portable protocol payload limit.');
  }
  return { ...limits };
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (
    timer as ReturnType<typeof setTimeout> & {
      unref?: () => void;
    }
  ).unref?.();
}
