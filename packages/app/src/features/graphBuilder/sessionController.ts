import { type GraphId, type Project, newId } from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import {
  GRAPH_BUILDER_LIMITS,
  GRAPH_BUILDER_PROTOCOL_VERSION,
  canonicalGraphBuilderAuthoringStringify,
  getGraphBuilderDecisionRepair,
  hashCanonicalGraphBuilderAuthoringValue,
  parseGraphBuilderDecision,
  parseGraphBuilderDocumentPatchResult,
  parseGraphBuilderReadResult,
  parseGraphValidationResult,
  toBoundedGraphBuilderIdentifier,
  type GraphBuilderDecision,
  type CompositionEdit,
  type GraphBuilderDocumentPatchResult,
  type GraphBuilderProjectDraftDelta,
  type GraphBuilderReadRequest,
  type GraphBuilderReadResult,
  type GraphBuilderSessionResult,
  type GraphDiagnostic,
  type GraphDraftDelta,
  type GraphValidationResult,
} from '../../domain/graphBuilder/index.js';
import { isImpactDiagnostic } from './impactReview.js';
import type { GraphBuilderDocumentAccess } from './editScope.js';
import type { GraphBuilderCommitOutcome } from './editorGateway.js';
import type { GraphBuilderExampleCheck } from './exampleVerification.js';
import type { GraphBuilderBaseIdentity } from './identity.js';
import type {
  HelperGraphDecision,
  VirtualGraphPolicyWorkspaceContext,
  VirtualGraphWorkspace,
} from './virtualGraphWorkspace.js';

type AuthoringProject = Omit<Project, 'data'>;

export type GraphBuilderPolicyUsage = {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  completeness: 'complete' | 'partial' | 'unavailable';
};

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
  lastEdit?: { fromRevision: number; graphs: ReturnType<VirtualGraphWorkspace['getLastEditGraphs']> };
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
  ): Promise<GraphBuilderPolicyExecutionResult>;
  kernel: {
    access?(id: GraphId): GraphBuilderDocumentAccess;
    checkpoint: VirtualGraphWorkspace['checkpoint'];
    getLastEditGraphs: VirtualGraphWorkspace['getLastEditGraphs'];
    compose?(patchId: string, decision: CompositionEdit): GraphBuilderDocumentPatchResult;
    editHelpers?(patchId: string, decision: HelperGraphDecision): GraphBuilderDocumentPatchResult;
    applyDocumentPatch(input: {
      patchId: string;
      expectedDraftRevision: number;
      unifiedDiff: string;
    }): GraphBuilderDocumentPatchResult;
    replaceDocument(input: {
      patchId: string;
      expectedDraftRevision: number;
      path: string;
      contents: string;
    }): GraphBuilderDocumentPatchResult;
    getDraft(): AuthoringProject;
    getProjectDraftDelta(): GraphBuilderProjectDraftDelta;
    getDraftRevision(): number;
    hasDraftChanges(): boolean;
  };
  limits?: Partial<GraphBuilderSessionLimits>;
  metricsSink?: GraphBuilderMetricsSink;
  policyVersion: string;
  read(
    request: GraphBuilderReadRequest,
    context: {
      requestId: string;
      requestIndex: number;
      observedDraftRevision: number;
      draft: AuthoringProject;
      abortSignal: AbortSignal;
    },
  ): Promise<GraphBuilderReadResult>;
  request: string;
  sessionId?: string;
  validateDraft(draft: AuthoringProject): GraphValidationResult;
  verifyExamples?(draft: AuthoringProject, signal: AbortSignal): Promise<GraphBuilderExampleCheck>;
  verifyIdentity(): {
    matches: boolean;
    currentFingerprint: string;
  };
};

type DocumentCoverage = {
  graphId: string;
  access: string;
  digest: string;
  intervals: DocumentInterval[];
  totalLength: number;
};

export class GraphBuilderSessionController {
  readonly #options: GraphBuilderSessionControllerOptions;
  readonly #limits: GraphBuilderSessionLimits;
  readonly #request: string;
  readonly #sessionId: string;
  readonly #startedAt = Date.now();
  #hardDeadlineAt: number;
  #reviewStartedAt?: number;
  #abortController = new AbortController();
  readonly #listeners = new Set<(state: GraphBuilderSessionViewState) => void>();
  readonly #usedResumeTokens = new Map<string, string>();
  readonly #usage: GraphBuilderPolicyUsage[] = [];
  #deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  #inactivityTimer: ReturnType<typeof setTimeout> | undefined;
  #clarificationTimer: ReturnType<typeof setTimeout> | undefined;
  #queue: Promise<void> = Promise.resolve();
  #state: GraphBuilderSessionViewState;
  #terminal = false;
  #policyAttempts = 0;
  #repairAttempts = 0;
  #consecutiveRepairAttempts = 0;
  #lastVerificationFailure?: string;
  #sameFailureCount = 0;
  #refinement?: PreviewCheckpoint;
  #undo?: PreviewCheckpoint;
  #failedExamples?: { revision: number; check: Extract<GraphBuilderExampleCheck, { status: 'failed' }> };
  #turnSequence = 0;
  #transcript: GraphBuilderTranscriptItem[] = [];
  #contextResults: GraphBuilderReadResult[] = [];
  #documentCoverage = new Map<string, DocumentCoverage>();
  #documentCoverageRevision: number | undefined;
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

  // Keep local caller review separate from the information sent on any
  // later refinement, get-diagnostics request or repair.
  getPolicyDiagnostics(): GraphDiagnostic[] {
    const visible: GraphDiagnostic[] = [];
    let blocked = false;
    for (const issue of this.#diagnostics) {
      // Human review findings must not crowd repair instructions out of a policy turn.
      if (isImpactDiagnostic(issue)) continue;
      if (issue.graphId && this.#options.kernel.access?.(issue.graphId as GraphId) === 'interface-only') {
        if (issue.severity === 'error') blocked = true;
      } else visible.push(issue);
    }
    if (blocked) {
      visible.push({
        diagnosticKey: 'restricted-caller',
        ruleId: 'restricted-caller',
        rulesVersion: '1',
        severity: 'error',
        verification: 'unverified',
        message:
          'A caller outside the readable scope failed validation. Preserve the original interface or request wider context.',
      });
    }
    return cloneDeep(visible);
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
      if (!this.#recheckIdentity()) {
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
      if (!this.#recheckIdentity()) {
        return;
      }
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
      const coverage = cloneDeep(this.#documentCoverage);
      this.#refinement = {
        preview: reviewed.preview,
        accept: checkpoint.accept,
        restore: () => {
          checkpoint.restore();
          this.#transcript.length = transcriptLength;
          this.#failedExamples = failedExamples;
          this.#contextResults = [];
          this.#documentCoverage = coverage;
          this.#documentCoverageRevision = draftRevision;
          this.#clearClarificationTimer();
        },
      };
      this.#transcript.push({
        type: 'refinement',
        turnId: toBoundedGraphBuilderIdentifier(`${this.#sessionId}:refine:${this.#turnSequence}`),
        draftRevision,
        previousSummary: reviewed.preview.summary,
        request,
      });
      this.#endReview();
      this.#contextResults = [];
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
      if (
        preview.unresolvedExampleRevision !== undefined &&
        approval?.acceptUnverifiedRevision !== preview.draftRevision
      )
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

  async #runPolicyLoop(initialPhase: GraphBuilderPolicyPhase): Promise<void> {
    let phase = initialPhase;
    let progress: string | undefined;
    // Local to a user turn. New answers, requests and accepted edits reset the pattern.
    const reads: string[] = [];

    while (!this.#terminal && !this.#abortController.signal.aborted) {
      if (!this.#checkHardDeadline()) return;
      if (!this.#hasPolicyBudget()) {
        this.#terminate({ status: 'budget-exhausted', diagnostics: this.#diagnostics });
        return;
      }
      if (!this.#recheckIdentity()) {
        return;
      }

      const nextPolicyAttempt = this.#policyAttempts + 1;
      const nextTurnSequence = this.#turnSequence + 1;
      const turnId = toBoundedGraphBuilderIdentifier(`${this.#sessionId}:turn:${nextTurnSequence}`);
      const attemptId = toBoundedGraphBuilderIdentifier(`${turnId}:attempt:${nextPolicyAttempt}`);
      const draftRevision = this.#options.kernel.getDraftRevision();
      let workspace: VirtualGraphPolicyWorkspaceContext;
      try {
        workspace = this.#options.buildWorkspaceContext();
        this.#synchronizeDocumentCoverage(workspace, draftRevision);
      } catch (error) {
        this.#fail(
          'projection-failed',
          'Graph Builder could not safely project the current virtual workspace.',
          undefined,
          error,
        );
        return;
      }
      const compacted = compactTranscript(this.#effectiveTranscript(), this.#limits.maxTranscriptBytes);
      if (compacted.overLimit) {
        this.#terminate({
          status: 'budget-exhausted',
          diagnostics: this.#diagnostics,
        });
        return;
      }
      const turn: GraphBuilderPolicyTurn = {
        protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
        policyVersion: this.#options.policyVersion,
        sessionId: this.#sessionId,
        turnId,
        attemptId,
        phase,
        userRequest: this.#request,
        draftRevision,
        workspace,
        transcript: compacted.items,
        contextResults: this.#contextResults,
        diagnostics: this.getPolicyDiagnostics()
          .sort((a, b) => diagnosticPriority(a) - diagnosticPriority(b))
          .slice(-8),
        remainingBudget: this.#remainingBudget(nextPolicyAttempt),
        contextMode: transcriptContextMode(compacted),
      };
      if (repeatsReadPattern(reads, 2)) {
        turn.diagnostics = [
          ...turn.diagnostics.slice(-7),
          {
            diagnosticKey: 'repeated-read',
            ruleId: 'repeated-read',
            rulesVersion: this.#options.base.validationRulesVersion,
            severity: 'warning',
            verification: 'verified',
            message:
              'These requests returned the same information twice. Use the available context, request a different page or clarify what is missing.',
          },
        ];
      }
      if (portableByteLength(turn) > this.#limits.maxPolicyTurnBytes) {
        this.#terminate({
          status: 'budget-exhausted',
          diagnostics: this.#diagnostics,
        });
        return;
      }
      // Workspace preparation, transcript compaction, and canonical byte measurement are
      // synchronous. Recheck the wall clock before reserving a physical call
      // because a timer cannot fire while those operations own the event loop.
      if (!this.#checkHardDeadline()) {
        return;
      }
      this.#policyAttempts = nextPolicyAttempt;
      this.#turnSequence = nextTurnSequence;
      this.#setState({
        status: phase,
        sessionId: this.#sessionId,
        policyAttempts: this.#policyAttempts,
        progress: progress ?? progressForPhase(phase),
      });

      let execution: GraphBuilderPolicyExecutionResult;
      try {
        this.#touchInactivityTimer();
        const { signal } = this.#abortController;
        execution = await waitForAbort(
          this.#options.executePolicy(turn, signal, () => {
            if (!signal.aborted) this.#touchInactivityTimer();
          }),
          signal,
        );
      } catch (error) {
        if (error instanceof GraphBuilderSessionWaitAbortedError && this.#terminal) {
          return;
        }
        this.#usage.push(getPolicyUsageFromError(error) ?? { completeness: 'unavailable' });
        if (this.#terminal) {
          return;
        }
        if (this.#abortController.signal.aborted) return;
        if (this.#usageBudgetExceeded()) {
          this.#terminate({
            status: 'budget-exhausted',
            diagnostics: this.#diagnostics,
          });
          return;
        }
        if (!this.#checkHardDeadline()) {
          return;
        }
        if (isRepairablePolicyExecutionError(error)) {
          this.#recordInvalidDecision(safelyReadProperty(error, 'cause'));
          if (!this.#consumeRepairAttempt()) {
            return;
          }
          phase = 'repairing';
          this.#touchInactivityTimer();
          continue;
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
      const usage = parsePolicyUsage(safelyReadProperty(execution, 'usage'));
      this.#usage.push(usage ?? { completeness: 'unavailable' });
      if (this.#terminal) {
        return;
      }
      if (this.#abortController.signal.aborted) return;
      if (!usage) {
        this.#fail('invalid-policy-usage', 'The AI provider returned invalid Graph Builder accounting data.');
        return;
      }
      if (this.#usageBudgetExceeded()) {
        this.#terminate({
          status: 'budget-exhausted',
          diagnostics: this.#diagnostics,
        });
        return;
      }
      if (!this.#checkHardDeadline()) {
        return;
      }
      if (!this.#acceptExecutionCorrelation(execution, turn)) {
        return;
      }
      if (!this.#recheckIdentity()) {
        return;
      }
      progress = undefined;
      let decision: GraphBuilderDecision;
      try {
        decision = parseGraphBuilderDecision(safelyReadProperty(execution, 'decision'));
      } catch (error) {
        this.#recordInvalidDecision(error);
        if (!this.#consumeRepairAttempt()) {
          return;
        }
        phase = 'repairing';
        continue;
      }
      // Keep the current draft as the single source of truth. Echoing large
      // replacement bodies or complete deltas can exhaust the next review.
      const item = { type: 'decision' as const, turnId, draftRevision, decision };
      this.#transcript.push('baseRevision' in decision ? compactTranscriptItem(item) : item);

      if (decision.type === 'request-context') {
        const results = await this.#executeReadBatch(decision.requests, turn);
        if (!results) {
          return;
        }
        // Ignore per-turn correlation IDs. A different result or pagination
        // cursor is progress, even if the model keeps using the same tool.
        const signature = hashCanonicalGraphBuilderAuthoringValue({
          requests: decision.requests,
          results: results.map(({ requestId, ...result }) => result),
        });
        reads.push(signature);
        if (reads.length > 6) reads.shift();
        if (repeatsReadPattern(reads, 3)) {
          this.#fail('context-stalled', 'The model kept requesting the same information without making progress.');
          return;
        }
        this.#contextResults = results;
        phase = 'gathering-context';
        continue;
      }

      if ('baseRevision' in decision) {
        reads.length = 0;
        if (
          decision.type === 'replace-document' &&
          decision.baseRevision === draftRevision &&
          !this.#hasCompleteDocumentCoverage(decision.path, draftRevision, turn.workspace)
        ) {
          this.#recordPolicyRepairDiagnostic(
            'replacement-requires-complete-document',
            `Read the complete current ${decision.path} document before replacing it. Use nextOffset continuation reads until the current revision is fully covered.`,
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
        this.#diagnostics = freshResult.diagnostics;

        if (freshResult.disposition === 'rejected') {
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
          this.#consecutiveRepairAttempts = 0;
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
        this.#contextResults = [];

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
    const batchAbort = new AbortController();
    const abortFromSession = () => batchAbort.abort(this.#abortController.signal.reason);
    this.#abortController.signal.addEventListener('abort', abortFromSession, { once: true });
    const draft = this.#options.kernel.getDraft();

    try {
      const promises = requests.map(async (request, requestIndex) => {
        const requestId = createReadRequestId(turnId, requestIndex);
        try {
          const rawResult = await waitForAbort(
            this.#options.read(request, {
              requestId,
              requestIndex,
              observedDraftRevision: draftRevision,
              draft,
              abortSignal: batchAbort.signal,
            }),
            batchAbort.signal,
          );
          try {
            return {
              kind: 'result' as const,
              result: parseGraphBuilderReadResult(rawResult),
            };
          } catch {
            batchAbort.abort('A Graph Builder read returned an invalid result');
            return { kind: 'protocol-error' as const };
          }
        } catch {
          batchAbort.abort('A Graph Builder read failed');
          return {
            kind: 'result' as const,
            result: {
              requestId,
              requestIndex,
              observedDraftRevision: draftRevision,
              status: 'failed' as const,
              error: {
                code: 'read-failed',
                message: 'The requested Graph Builder context could not be read.',
              },
            },
          };
        }
      });
      const outcomes = await Promise.all(promises);
      this.#touchInactivityTimer();
      if (this.#abortController.signal.aborted) return undefined;
      if (this.#terminal) {
        return undefined;
      }
      if (!this.#checkHardDeadline()) {
        return undefined;
      }
      if (!this.#recheckIdentity()) {
        return undefined;
      }
      if (outcomes.some((outcome) => outcome.kind === 'protocol-error')) {
        this.#fail('invalid-read-result', 'Graph Builder received an invalid context result.');
        return undefined;
      }
      const rawResults = outcomes.flatMap((outcome) => (outcome.kind === 'result' ? [outcome.result] : []));
      for (const [requestIndex, result] of rawResults.entries()) {
        const expectedRequestId = createReadRequestId(turnId, requestIndex);
        if (
          result.observedDraftRevision !== draftRevision ||
          result.requestIndex !== requestIndex ||
          result.requestId !== expectedRequestId
        ) {
          this.#fail('mismatched-read-result', 'Graph Builder received an incorrectly correlated context result.');
          return undefined;
        }
      }
      // A first read materializes the digest of a previously unopened graph. Only
      // credit ranges delivered to the policy against that host-owned digest.
      let workspace = turn.workspace;
      if (
        requests.some(
          (request) =>
            request.type === 'read-virtual-document' &&
            workspace.documents.some((doc) => doc.path === request.path && doc.digest === undefined),
        )
      ) {
        workspace = this.#options.buildWorkspaceContext();
        this.#synchronizeDocumentCoverage(workspace, draftRevision);
      }
      const results = this.#fitReadResultsToNextPolicyTurn(rawResults, { ...turn, workspace });
      this.#recordDocumentReadCoverage(results, requests, workspace, draftRevision);
      for (const result of results) {
        this.#transcript.push({
          type: 'read-result',
          turnId,
          draftRevision,
          result,
        });
      }
      return results;
    } finally {
      this.#abortController.signal.removeEventListener('abort', abortFromSession);
    }
  }

  #fitReadResultsToNextPolicyTurn(
    results: GraphBuilderReadResult[],
    currentTurn: GraphBuilderPolicyTurn,
  ): GraphBuilderReadResult[] {
    const budgetFailures = results.map((result) => readResultBudgetFailure(result));
    const retained = [...budgetFailures];

    for (let requestIndex = 0; requestIndex < results.length; requestIndex += 1) {
      const candidate = [...retained];
      candidate[requestIndex] = results[requestIndex]!;
      if (this.#readResultsFitNextPolicyTurn(candidate, currentTurn)) {
        retained[requestIndex] = results[requestIndex]!;
      }
    }

    return retained;
  }

  #readResultsFitNextPolicyTurn(results: GraphBuilderReadResult[], currentTurn: GraphBuilderPolicyTurn): boolean {
    // The candidate results occupy contextResults on the immediate next turn.
    // They enter the transcript only after that turn, so budgeting them twice
    // would reject useful reads and charge the provider for duplicate context.
    const compacted = compactTranscript(this.#effectiveTranscript(results), this.#limits.maxTranscriptBytes);
    if (compacted.overLimit) {
      return false;
    }

    const nextPolicyAttempt = this.#policyAttempts + 1;
    const nextTurnSequence = this.#turnSequence + 1;
    const nextTurnId = toBoundedGraphBuilderIdentifier(`${this.#sessionId}:turn:${nextTurnSequence}`);
    const prospectiveTurn: GraphBuilderPolicyTurn = {
      ...currentTurn,
      turnId: nextTurnId,
      attemptId: toBoundedGraphBuilderIdentifier(`${nextTurnId}:attempt:${nextPolicyAttempt}`),
      phase: 'gathering-context',
      transcript: compacted.items,
      contextResults: results,
      remainingBudget: this.#remainingBudget(nextPolicyAttempt),
      contextMode: transcriptContextMode(compacted),
    };
    return portableByteLength(prospectiveTurn) <= this.#limits.maxPolicyTurnBytes;
  }

  #effectiveTranscript(
    contextResults: readonly GraphBuilderReadResult[] = this.#contextResults,
  ): GraphBuilderTranscriptItem[] {
    const currentRevision = this.#options.kernel.getDraftRevision();
    const activeReadRequestIds = new Set(contextResults.map((result) => result.requestId));
    return this.#transcript.flatMap((item) => {
      if (item.type !== 'read-result') {
        return [item];
      }
      if (activeReadRequestIds.has(item.result.requestId)) {
        return [];
      }
      if (item.draftRevision === currentRevision) return [item];
      // Only exact document bodies may survive a revision. Catalogs and
      // dynamic ports can change when another graph's interface changes.
      const result = item.result;
      const path = result.status === 'ok' ? safelyReadProperty(result.payload, 'path') : undefined;
      const known = typeof path === 'string' ? this.#documentCoverage.get(path) : undefined;
      if (
        known &&
        typeof path === 'string' &&
        virtualDocumentReadInterval(result, path, item.draftRevision, known.totalLength, known.digest)
      )
        return [item];
      return [compactTranscriptItem(item)];
    });
  }

  #synchronizeDocumentCoverage(workspace: VirtualGraphPolicyWorkspaceContext, draftRevision: number): void {
    // Revision guards the write. Reads survive unrelated edits only while
    // identity, access and exact contents still match.
    this.#documentCoverageRevision = draftRevision;

    const currentPaths = new Set(workspace.documents.map((document) => document.path));
    for (const path of this.#documentCoverage.keys()) {
      if (!currentPaths.has(path)) {
        this.#documentCoverage.delete(path);
      }
    }
    for (const descriptor of workspace.documents) {
      if (descriptor.digest === undefined || descriptor.totalLength === undefined) {
        this.#documentCoverage.delete(descriptor.path);
        continue;
      }
      const current = this.#documentCoverage.get(descriptor.path);
      if (
        !current ||
        current.graphId !== descriptor.graphId ||
        current.access !== descriptor.access ||
        current.digest !== descriptor.digest ||
        current.totalLength !== descriptor.totalLength
      ) {
        this.#documentCoverage.set(descriptor.path, {
          graphId: descriptor.graphId,
          access: descriptor.access,
          digest: descriptor.digest,
          intervals: [],
          totalLength: descriptor.totalLength,
        });
      }
    }

    const activeDocument = workspace.activeDocument;
    const descriptor = workspace.documents.find((document) => document.path === activeDocument.path);
    if (
      descriptor &&
      activeDocument.digest === descriptor.digest &&
      activeDocument.totalLength === descriptor.totalLength &&
      activeDocument.startOffset >= 0 &&
      activeDocument.endOffset >= activeDocument.startOffset &&
      activeDocument.endOffset <= descriptor.totalLength &&
      activeDocument.content.length === activeDocument.endOffset - activeDocument.startOffset
    ) {
      this.#addDocumentCoverageInterval(activeDocument.path, [activeDocument.startOffset, activeDocument.endOffset]);
    }
  }

  #recordDocumentReadCoverage(
    results: readonly GraphBuilderReadResult[],
    requests: readonly GraphBuilderReadRequest[],
    workspace: VirtualGraphPolicyWorkspaceContext,
    draftRevision: number,
  ): void {
    if (this.#documentCoverageRevision !== draftRevision) {
      return;
    }
    for (const result of results) {
      const request = requests[result.requestIndex];
      if (request?.type !== 'read-virtual-document') {
        continue;
      }
      const descriptor = workspace.documents.find((doc) => doc.path === request.path);
      if (descriptor?.digest === undefined || descriptor.totalLength === undefined) continue;
      const interval = virtualDocumentReadInterval(
        result,
        descriptor.path,
        draftRevision,
        descriptor.totalLength,
        descriptor.digest,
      );
      const requestedStartOffset = request.startOffset;
      const payload = result.status === 'ok' ? result.payload : undefined;
      const resultStartLine =
        payload != null && typeof payload === 'object' && !Array.isArray(payload)
          ? safelyReadProperty(payload, 'startLine')
          : undefined;
      if (
        interval &&
        (requestedStartOffset === undefined
          ? resultStartLine === (request.startLine ?? 1)
          : interval[0] === requestedStartOffset)
      ) {
        this.#addDocumentCoverageInterval(descriptor.path, interval);
      }
    }
  }

  #addDocumentCoverageInterval(path: string, interval: DocumentInterval): void {
    const coverage = this.#documentCoverage.get(path);
    if (!coverage) {
      return;
    }
    coverage.intervals = mergeDocumentIntervals([...coverage.intervals, interval]);
  }

  #hasCompleteDocumentCoverage(
    path: string,
    draftRevision: number,
    workspace: VirtualGraphPolicyWorkspaceContext,
  ): boolean {
    if (this.#documentCoverageRevision !== draftRevision) {
      return false;
    }
    const descriptor = workspace.documents.find((document) => document.path === path);
    const coverage = this.#documentCoverage.get(path);
    return (
      descriptor !== undefined &&
      coverage !== undefined &&
      coverage.digest === descriptor.digest &&
      coverage.totalLength === descriptor.totalLength &&
      (descriptor.totalLength === 0 ||
        (coverage.intervals.length === 1 &&
          coverage.intervals[0]![0] === 0 &&
          coverage.intervals[0]![1] === descriptor.totalLength))
    );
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
        if (!kernel.compose) throw new Error('This runtime does not support composition.');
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
        if (!kernel.editHelpers) throw new Error('This runtime does not support helper graphs.');
        return kernel.editHelpers(patchId, decision);
    }
  }

  #recordEditResult(turnId: string, result: GraphBuilderDocumentPatchResult) {
    const draftRevision = result.disposition === 'replayed' ? result.original.draftRevision : result.draftRevision;
    this.#transcript.push(compactTranscriptItem({ type: 'patch-result', turnId, draftRevision, result }));
  }

  async #checkDraft() {
    if (!this.#recheckIdentity()) {
      return;
    }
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
        examples = await waitForAbort(this.#options.verifyExamples(draft, signal), signal);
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
    this.#diagnostics = validation.diagnostics;
    if (examples?.status === 'passed') this.#failedExamples = undefined;
    if (examples?.status === 'failed') this.#failedExamples = { revision: draftRevision, check: examples };
    if (examples?.status === 'failed' || !checked.valid) {
      if (examples?.status === 'failed')
        this.#diagnostics = [...examples.diagnostics, ...this.#diagnostics].slice(
          0,
          GRAPH_BUILDER_LIMITS.maxArrayItems,
        );
      // A cosmetic patch resets the consecutive patch budget, but it does not
      // demonstrate progress on a repeatedly failing final check.
      const signature = JSON.stringify(
        this.#diagnostics
          .filter((d) => d.severity === 'error')
          .map((d) => d.diagnosticKey)
          .sort(),
      );
      this.#sameFailureCount = signature === this.#lastVerificationFailure ? this.#sameFailureCount + 1 : 1;
      this.#lastVerificationFailure = signature;
      if (this.#sameFailureCount >= 3) {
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
    const lastEdit = this.#refinement && {
      fromRevision: this.#refinement.preview.draftRevision,
      graphs: this.#options.kernel.getLastEditGraphs(),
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
      summary: deterministicSummary(delta),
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
    preview.canRefine = Date.now() < this.#hardDeadlineAt && this.#hasPolicyBudget();
    // Automated work is complete. Preview review is user-paced and therefore
    // is not bounded by provider/read inactivity or the active-work deadline.
    this.#clearInactivityTimer();
    this.#clearDeadlineTimer();
    this.#reviewStartedAt = Date.now();
    this.#lastVerificationFailure = undefined;
    this.#sameFailureCount = 0;
    this.#setState({ status: 'ready-for-preview', sessionId: this.#sessionId, preview, refinementIssue });
  }

  #acceptExecutionCorrelation(execution: GraphBuilderPolicyExecutionResult, turn: GraphBuilderPolicyTurn): boolean {
    if (
      safelyReadProperty(execution, 'protocolVersion') !== GRAPH_BUILDER_PROTOCOL_VERSION ||
      safelyReadProperty(execution, 'policyVersion') !== turn.policyVersion ||
      safelyReadProperty(execution, 'sessionId') !== this.#sessionId ||
      safelyReadProperty(execution, 'turnId') !== turn.turnId ||
      safelyReadProperty(execution, 'attemptId') !== turn.attemptId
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

  #remainingBudget(policyAttempts = this.#policyAttempts): GraphBuilderRemainingBudget {
    const totals = this.#usageTotals();
    return {
      policyAttempts: Math.max(0, this.#limits.maxPolicyAttempts - policyAttempts),
      repairAttempts: Math.max(0, this.#limits.maxRepairAttempts - this.#consecutiveRepairAttempts),
      milliseconds: Math.min(this.#limits.maxWallTimeMs, Math.max(0, this.#hardDeadlineAt - Date.now())),
      inputTokens: Math.max(0, this.#limits.maxInputTokens - (totals.inputTokens ?? 0)),
      outputTokens: Math.max(0, this.#limits.maxOutputTokens - (totals.outputTokens ?? 0)),
      costUsd: Math.max(0, this.#limits.maxCostUsd - (totals.costUsd ?? 0)),
    };
  }

  #usageTotals(): {
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
  } {
    const total = (field: 'inputTokens' | 'outputTokens' | 'costUsd') => {
      const values = this.#usage.flatMap((usage) => (usage[field] === undefined ? [] : [usage[field]]));
      return values.length === 0 ? undefined : values.reduce((sum, value) => sum + value, 0);
    };
    return {
      inputTokens: total('inputTokens'),
      outputTokens: total('outputTokens'),
      costUsd: total('costUsd'),
    };
  }

  #usageBudgetExceeded(): boolean {
    const totals = this.#usageTotals();
    return (
      (totals.inputTokens !== undefined && totals.inputTokens > this.#limits.maxInputTokens) ||
      (totals.outputTokens !== undefined && totals.outputTokens > this.#limits.maxOutputTokens) ||
      (totals.costUsd !== undefined && totals.costUsd > this.#limits.maxCostUsd)
    );
  }

  // Use the same limits when offering a refinement and before dispatching it.
  // The last allowed repair can still succeed when no further retries remain.
  #hasPolicyBudget(): boolean {
    const { policyAttempts, inputTokens, outputTokens, costUsd } = this.#remainingBudget();
    return (
      policyAttempts > 0 &&
      this.#consecutiveRepairAttempts <= this.#limits.maxRepairAttempts &&
      inputTokens > 0 &&
      outputTokens > 0 &&
      costUsd > 0
    );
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
    const refinement = this.#refinement;
    this.#refinement = undefined;
    const issue = refinement && refinementFailure(result);
    if (refinement && issue) {
      this.#restoreRefinement(refinement, issue);
      return;
    }
    this.#terminal = true;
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
    const completeness = combineUsageCompleteness(this.#usage);
    const totals = this.#usageTotals();
    try {
      (this.#options.metricsSink ?? NOOP_GRAPH_BUILDER_METRICS_SINK).record({
        protocolVersion: GRAPH_BUILDER_METRICS_VERSION,
        outcome: result.status,
        ...(result.status === 'failed' ? { failureCode: result.failure.code } : {}),
        durationMs: this.#elapsedMs(),
        policyAttempts: this.#policyAttempts,
        repairAttempts: this.#repairAttempts,
        inputTokens: totals.inputTokens,
        outputTokens: totals.outputTokens,
        costUsd: totals.costUsd,
        usageCompleteness: completeness,
      });
    } catch {
      // Metrics are optional and must never affect a session outcome.
    }
  }

  #elapsedMs(): number {
    return Math.max(0, Date.now() - this.#startedAt);
  }

  #recordInvalidDecision(error: unknown): void {
    const { ruleId, message } = getGraphBuilderDecisionRepair(error);
    this.#recordPolicyRepairDiagnostic(ruleId, message);
  }

  #recordPolicyRepairDiagnostic(ruleId: string, message: string): void {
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
    this.#repairAttempts += 1;
    this.#consecutiveRepairAttempts += 1;
    if (this.#consecutiveRepairAttempts <= this.#limits.maxRepairAttempts) {
      return true;
    }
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

// Detect A-A-A and A-B-A-B-A-B. Nudge once after the second occurrence.
function repeatsReadPattern(reads: string[], count: 2 | 3) {
  return [1, 2].some((size) => {
    const recent = reads.slice(-size * count);
    return recent.length === size * count && recent.every((entry, index) => entry === recent[index % size]);
  });
}

function diagnosticPriority(diagnostic: GraphDiagnostic) {
  if (diagnostic.severity === 'error') return 2;
  return diagnostic.ruleId.startsWith('design-') ? 1 : 0;
}

type DocumentInterval = readonly [startOffset: number, endOffset: number];

function mergeDocumentIntervals(intervals: readonly DocumentInterval[]): DocumentInterval[] {
  const merged: DocumentInterval[] = [];
  for (const [startOffset, endOffset] of [...intervals].sort(
    ([leftStart, leftEnd], [rightStart, rightEnd]) => leftStart - rightStart || rightEnd - leftEnd,
  )) {
    const previous = merged.at(-1);
    if (!previous || startOffset > previous[1]) {
      merged.push([startOffset, endOffset]);
    } else if (endOffset > previous[1]) {
      merged[merged.length - 1] = [previous[0], endOffset];
    }
  }
  return merged;
}

function virtualDocumentReadInterval(
  result: GraphBuilderReadResult,
  path: string,
  draftRevision: number,
  totalLength: number,
  digest: string,
): DocumentInterval | undefined {
  if (result.status !== 'ok' || result.observedDraftRevision !== draftRevision) {
    return undefined;
  }
  const payload = result.payload;
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return undefined;
  }
  const payloadPath = safelyReadProperty(payload, 'path');
  const payloadRevision = safelyReadProperty(payload, 'draftRevision');
  const payloadDigest = safelyReadProperty(payload, 'digest');
  const payloadTotalLength = safelyReadProperty(payload, 'totalLength');
  const startOffset = safelyReadProperty(payload, 'startOffset');
  const endOffset = safelyReadProperty(payload, 'endOffset');
  const contents = safelyReadProperty(payload, 'contents');
  if (
    payloadPath !== path ||
    payloadRevision !== draftRevision ||
    payloadDigest !== digest ||
    payloadTotalLength !== totalLength ||
    typeof startOffset !== 'number' ||
    !Number.isSafeInteger(startOffset) ||
    startOffset < 0 ||
    typeof endOffset !== 'number' ||
    !Number.isSafeInteger(endOffset) ||
    endOffset < startOffset ||
    endOffset > totalLength ||
    typeof contents !== 'string' ||
    contents.length !== endOffset - startOffset
  ) {
    return undefined;
  }
  return [startOffset, endOffset];
}

function compactTranscript(
  transcript: GraphBuilderTranscriptItem[],
  maxBytes: number,
): {
  compacted: boolean;
  items: GraphBuilderTranscriptItem[];
  overLimit: boolean;
} {
  if (portableByteLength(transcript) <= maxBytes) {
    return { compacted: false, items: cloneDeep(transcript), overLimit: false };
  }

  const compactedItems = transcript.map(compactTranscriptItem);
  if (portableByteLength(compactedItems) > maxBytes) {
    return { compacted: true, items: [], overLimit: true };
  }

  // Preserve as many recent full bodies as fit, while retaining a stable
  // identity/digest entry for every older turn. This never evicts dedupe
  // evidence merely to make the next provider request fit.
  const retained = [...compactedItems];
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const candidate = [...retained];
    candidate[index] = transcript[index]!;
    if (portableByteLength(candidate) <= maxBytes) {
      retained[index] = transcript[index]!;
    }
  }
  return { compacted: true, items: cloneDeep(retained), overLimit: false };
}

function transcriptContextMode(
  transcript: ReturnType<typeof compactTranscript>,
): GraphBuilderPolicyTurn['contextMode'] {
  return transcript.compacted || transcript.items.some((item) => item.type === 'compacted') ? 'compacted' : 'full';
}

function compactTranscriptItem(item: GraphBuilderTranscriptItem): GraphBuilderTranscriptItem {
  if (
    item.type === 'compacted' ||
    item.type === 'clarification-answer' ||
    item.type === 'refinement' ||
    (item.type === 'decision' && item.decision.type === 'clarify')
  ) {
    return cloneDeep(item);
  }
  return {
    type: 'compacted',
    originalType: item.type,
    ...(item.type === 'patch-result' ? { patchId: item.result.patchId } : {}),
    turnId: item.turnId,
    draftRevision: item.draftRevision,
    digest: hashCanonicalGraphBuilderAuthoringValue(item),
    summary: transcriptItemSummary(item),
  };
}

function transcriptItemSummary(item: GraphBuilderFullTranscriptItem): string {
  switch (item.type) {
    case 'decision':
      if (item.decision.type === 'request-context') {
        return `Decision requested ${item.decision.requests.length} context reads.`;
      }
      if (item.decision.type === 'compose') {
        return (
          'Compose targets: ' +
          item.decision.graphs
            .map((g) => g.target + (g.name ? ' (' + g.name + ')' : ''))
            .join(', ')
            .slice(0, 512)
        );
      }
      if (item.decision.type === 'apply-patch') {
        return `Decision proposed a virtual-document patch for revision ${item.decision.baseRevision.toString(10)}.`;
      }
      if (item.decision.type === 'replace-document') {
        return `Decision proposed replacing ${item.decision.path} at revision ${item.decision.baseRevision.toString(10)}.`;
      }
      return `Decision type: ${item.decision.type}.`;
    case 'read-result':
      return `Read ${item.result.requestId} completed with ${item.result.status}.`;
    case 'patch-result': {
      const result = item.result.disposition === 'replayed' ? item.result.original : item.result;
      return `Patch ${item.result.patchId} completed with ${result.disposition}.`;
    }
    case 'refinement':
    case 'clarification-answer':
      return 'User response retained in full.';
  }
}

function portableByteLength(value: unknown): number {
  // Aggregate transcripts and parallel read batches may temporarily exceed the
  // per-envelope portable limit before compaction. Measure those data-only
  // candidates with the larger authoring serializer, then enforce the much
  // tighter session limit at each caller.
  return new TextEncoder().encode(canonicalGraphBuilderAuthoringStringify(value)).byteLength;
}

function createReadRequestId(turnId: string, requestIndex: number): string {
  return toBoundedGraphBuilderIdentifier(`${turnId}:read:${requestIndex}`);
}

function readResultBudgetFailure(result: GraphBuilderReadResult): GraphBuilderReadResult {
  return {
    requestId: result.requestId,
    requestIndex: result.requestIndex,
    observedDraftRevision: result.observedDraftRevision,
    status: 'failed',
    error: {
      code: 'read-result-budget-exceeded',
      message: 'This result did not fit the aggregate Graph Builder context budget. Request fewer or narrower reads.',
    },
  };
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

function combineUsageCompleteness(usage: GraphBuilderPolicyUsage[]): 'complete' | 'partial' | 'unavailable' {
  if (usage.length === 0 || usage.every((entry) => entry.completeness === 'unavailable')) {
    return 'unavailable';
  }
  return usage.every((entry) => entry.completeness === 'complete') ? 'complete' : 'partial';
}

function getPolicyUsageFromError(error: unknown): GraphBuilderPolicyUsage | undefined {
  const usage = safelyReadProperty(error, 'usage');
  if (usage == null || typeof usage !== 'object') {
    return undefined;
  }
  return parsePolicyUsage(usage);
}

function isRepairablePolicyExecutionError(error: unknown): boolean {
  return safelyReadProperty(error, 'code') === 'invalid-decision';
}

function safelyReadProperty(value: unknown, property: string): unknown {
  if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
    return undefined;
  }
  try {
    return Reflect.get(value, property);
  } catch {
    return undefined;
  }
}

function parsePolicyUsage(usageValue: unknown): GraphBuilderPolicyUsage | undefined {
  if (usageValue == null || typeof usageValue !== 'object') {
    return undefined;
  }
  const completeness = safelyReadProperty(usageValue, 'completeness');
  const inputTokens = safelyReadProperty(usageValue, 'inputTokens');
  const outputTokens = safelyReadProperty(usageValue, 'outputTokens');
  const costUsd = safelyReadProperty(usageValue, 'costUsd');
  if (completeness !== 'complete' && completeness !== 'partial' && completeness !== 'unavailable') {
    return undefined;
  }
  const optionalTokenCount = (value: unknown) =>
    value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  const optionalCost = (value: unknown) =>
    value === undefined ||
    (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER);
  if (!optionalTokenCount(inputTokens) || !optionalTokenCount(outputTokens) || !optionalCost(costUsd)) {
    return undefined;
  }
  const presentFieldCount = [inputTokens, outputTokens, costUsd].filter((value) => value !== undefined).length;
  if (
    (completeness === 'complete' && presentFieldCount !== 3) ||
    (completeness === 'partial' && (presentFieldCount === 0 || presentFieldCount === 3)) ||
    (completeness === 'unavailable' && presentFieldCount !== 0)
  ) {
    return undefined;
  }
  return {
    completeness,
    ...(inputTokens === undefined ? {} : { inputTokens: inputTokens as number }),
    ...(outputTokens === undefined ? {} : { outputTokens: outputTokens as number }),
    ...(costUsd === undefined ? {} : { costUsd: costUsd as number }),
  };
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

class GraphBuilderSessionWaitAbortedError extends Error {
  constructor() {
    super('Graph Builder stopped waiting for canceled work.');
    this.name = 'GraphBuilderSessionWaitAbortedError';
  }
}

function waitForAbort<T>(pending: Promise<T>, abortSignal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      abortSignal.removeEventListener('abort', onAbort);
      reject(new GraphBuilderSessionWaitAbortedError());
    };
    if (abortSignal.aborted) {
      reject(new GraphBuilderSessionWaitAbortedError());
    } else {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
    // Attach both reactions even when the signal was already aborted. The
    // pending adapter was created before this helper was entered and may reject
    // later; consuming that settlement prevents an unhandled rejection.
    pending.then(
      (value) => {
        abortSignal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        abortSignal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function toPortableBaseIdentity(base: GraphBuilderBaseIdentity) {
  return {
    projectId: base.projectId,
    activeGraphId: base.activeGraphId,
    editorRevision: base.editorRevision,
    projectFingerprint: base.projectFingerprint,
    registryContractFingerprint: base.registryContractFingerprint,
    referencedProjectsFingerprint: base.referencedProjectsFingerprint,
    policyConfigFingerprint: base.policyConfigFingerprint,
    validationRulesVersion: base.validationRulesVersion,
    protocolVersion: base.protocolVersion,
  };
}
