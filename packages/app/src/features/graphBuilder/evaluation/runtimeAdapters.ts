import type { GraphId } from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import {
  GRAPH_BUILDER_PROTOCOL_VERSION,
  canonicalGraphBuilderAuthoringStringify,
  hashCanonicalGraphBuilderValue,
  hashGraphBuilderString,
  type GraphDiagnostic,
} from '../graphBuilderDomain.js';
import {
  GRAPH_BUILDER_VALIDATION_RULES_VERSION,
  graphBuilderBaseIdentityMatches,
  type GraphBuilderBaseIdentity,
} from '../identity.js';
import {
  runLegacyGraphBuilderDraft,
  type LegacyGraphBuilderAgentExecution,
  type LegacyGraphBuilderAgentExecutor,
} from '../legacyDraftRunner.js';
import { createGraphBuilderAuthoringCatalog } from '../authoringCatalog.js';
import { createPlanBGraphBuilderSessionRuntime } from '../planBSessionRuntime.js';
import {
  isGraphBuilderTerminalViewState,
  type GraphBuilderPolicyExecutionResult,
  type GraphBuilderPolicyTurn,
  type GraphBuilderSessionViewState,
} from '../sessionController.js';
import type {
  GraphBuilderEvaluationAdapter,
  GraphBuilderEvaluationAdapterInput,
  GraphBuilderEvaluationAdapterResult,
  GraphBuilderEvaluationAuditSurface,
} from './harness.js';
import type { GraphBuilderProviderAttempt } from './contracts.js';

export type PlanBGraphBuilderEvaluationPolicyExecutor = (
  turn: GraphBuilderPolicyTurn,
  context: Readonly<{
    fixture: GraphBuilderEvaluationAdapterInput['fixture'];
    trial: number;
    abortSignal: AbortSignal;
    reportActivity: () => void;
  }>,
) => Promise<GraphBuilderPolicyExecutionResult>;

export type GraphBuilderEvaluationTrialCollector = Readonly<{
  requiredAuditSurfaceKinds?: readonly ('log' | 'recording')[];
  takeAuditedSurfaces(): readonly GraphBuilderEvaluationAuditSurface[];
  takeProviderAttempts(): readonly GraphBuilderProviderAttempt[];
}>;

export type CreatePlanBGraphBuilderEvaluationAdapterOptions = Readonly<{
  createTrialCollector?: (input: GraphBuilderEvaluationAdapterInput) => GraphBuilderEvaluationTrialCollector;
  executePolicy: PlanBGraphBuilderEvaluationPolicyExecutor;
}>;

export type CreateHardenedLegacyGraphBuilderEvaluationAdapterOptions = Readonly<{
  createTrialCollector?: (input: GraphBuilderEvaluationAdapterInput) => GraphBuilderEvaluationTrialCollector;
  executeAgent: LegacyGraphBuilderAgentExecutor;
}>;

/**
 * Runs the hardened legacy policy against the same private draft runner used
 * by production. As-shipped legacy remains artifact-only because that retired
 * implementation cannot be reconstructed from the hardened runtime.
 */
export function createHardenedLegacyGraphBuilderEvaluationAdapter(
  options: CreateHardenedLegacyGraphBuilderEvaluationAdapterOptions,
): GraphBuilderEvaluationAdapter {
  const usedCollectors = new WeakSet<object>();
  const seenProviderAttemptIds = new Set<string>();
  return async (input) => {
    if (input.resultSlot !== 'hardened-legacy') {
      throw new Error(
        input.resultSlot === 'as-shipped-legacy'
          ? 'As-shipped legacy evaluation requires its preserved baseline artifact.'
          : `Hardened legacy evaluation cannot populate result slot "${input.resultSlot}".`,
      );
    }

    const trialCollector = createTrialCollector(options.createTrialCollector, input, usedCollectors);
    const base = createEvaluationBaseIdentity(input);
    const sessionAbort = new AbortController();
    const unlinkAbort = forwardAbort(input.signal, sessionAbort);
    const auditedAgentInputs: GraphBuilderEvaluationAuditSurface[] = [];
    let agentInvocation = 0;
    let cancellationRequested = false;
    const executeAgent = async (execution: LegacyGraphBuilderAgentExecution): Promise<void> => {
      agentInvocation += 1;
      auditedAgentInputs.push({
        kind: 'source-input',
        label: `legacy-agent-input-${String(agentInvocation).padStart(4, '0')}`,
        value: {
          graphProjection: execution.graphProjection,
          request: execution.request,
        },
      });
      const pending = options.executeAgent({
        ...execution,
        abortSignal: sessionAbort.signal,
      });
      if (input.fixture.expectation.gates.cancellationRollback) {
        cancellationRequested = true;
        sessionAbort.abort('Synthetic evaluation cancellation');
      }
      await pending;
    };

    let result: GraphBuilderEvaluationAdapterResult;
    try {
      const { activeGraphId, project, referencedProjects, registry } = input.materialization;
      const draft = await runLegacyGraphBuilderDraft({
        abortSignal: sessionAbort.signal,
        activeGraphId,
        baseProject: project,
        catalog: createGraphBuilderAuthoringCatalog(input.materialization),
        executeAgent,
        referencedProjects,
        registry,
        request: input.fixture.request,
      });
      if (draft.status === 'canceled') {
        result = { outcome: 'canceled' };
      } else if (draft.status === 'no-change') {
        result = { outcome: 'no-change', answer: draft.summary };
      } else if (!graphBuilderBaseIdentityMatches(base, identityAtApply(input))) {
        result = { outcome: 'conflicted', conflict: { baseChanged: true, commitRejected: true } };
      } else {
        input.materialization.project = cloneDeep(draft.draft);
        result = { outcome: 'success' };
      }
    } catch {
      input.signal.throwIfAborted();
      result = { outcome: 'failed', diagnostics: [{ code: 'evaluation-adapter-error', severity: 'error' }] };
    } finally {
      unlinkAbort();
    }
    return {
      ...result,
      cancellationRequested,
      ...takeTrialCollection(trialCollector, seenProviderAttemptIds, auditedAgentInputs),
    };
  };
}

/**
 * Runs checked fixtures through the same host runtime factory as the
 * production Plan B hook. The policy executor is explicit so normal tests can
 * use deterministic scripted decisions while credentialed evaluation can use
 * the real policy runner.
 */
export function createPlanBGraphBuilderEvaluationAdapter(
  options: CreatePlanBGraphBuilderEvaluationAdapterOptions,
): GraphBuilderEvaluationAdapter {
  const usedCollectors = new WeakSet<object>();
  const seenProviderAttemptIds = new Set<string>();
  return async (input) => {
    if (input.resultSlot !== 'plan-b') {
      throw new Error(`Plan B evaluation cannot populate result slot "${input.resultSlot}".`);
    }

    const trialCollector = createTrialCollector(options.createTrialCollector, input, usedCollectors);
    const policyInputs: GraphBuilderEvaluationAuditSurface[] = [];
    const base = createEvaluationBaseIdentity(input);
    let current = base;
    let cancellationRequested = false;
    let result: GraphBuilderEvaluationAdapterResult;
    try {
      const runtime = createPlanBGraphBuilderSessionRuntime({
        activeGraphId: input.materialization.activeGraphId,
        editScope:
          input.fixture.capability === 'multi-graph-edit'
            ? {
                kind: 'additional-graphs',
                graphIds: (Object.keys(input.materialization.project.graphs) as GraphId[]).filter(
                  (id) => id !== input.materialization.activeGraphId,
                ),
              }
            : { kind: 'current-graph', allowCreateGraphs: input.fixture.capability === 'workflow-tree' },
        authoringProject: cloneDeep(input.materialization.project),
        base,
        commit: ({ draft, draftRevision, summary }) => {
          if (!graphBuilderBaseIdentityMatches(base, current)) {
            return {
              status: 'conflicted',
              commitId: `${base.projectId}:evaluation:${input.trial}`,
              currentFingerprint: current.projectFingerprint,
              reason: 'Synthetic evaluation identity changed before Apply.',
            };
          }
          input.materialization.project = cloneDeep(draft);
          return {
            status: 'committed',
            commitId: `${base.projectId}:evaluation:${input.trial}`,
            draftRevision,
            summary,
          };
        },
        executePolicy: async (turn, abortSignal, reportActivity) => {
          policyInputs.push({
            kind: 'source-input',
            label: `policy-turn-${String(policyInputs.length + 1).padStart(4, '0')}`,
            value: cloneDeep(turn),
          });
          const pending = options.executePolicy(turn, {
            fixture: input.fixture,
            trial: input.trial,
            abortSignal,
            reportActivity,
          });
          if (input.fixture.expectation.gates.cancellationRollback) {
            cancellationRequested = true;
            void runtime.controller.cancel();
          }
          return pending;
        },
        mutableBoundaryGraphIds: isSyntheticTransientCanvas(input) ? [input.materialization.activeGraphId] : [],
        projectDataManifest: [],
        referencedProjects: input.materialization.referencedProjects,
        registry: input.materialization.registry,
        request: input.fixture.request,
        safeSettingsAdapters: input.materialization.safeSettingsAdapters,
        sessionId: `evaluation-${input.fixture.id}-${input.trial}`,
        verifyIdentity: () => ({
          matches: graphBuilderBaseIdentityMatches(base, current),
          currentFingerprint: current.projectFingerprint,
        }),
      });
      const cancel = () => void runtime.controller.cancel();
      input.signal.addEventListener('abort', cancel, { once: true });
      try {
        await runtime.controller.start();
        if (runtime.controller.getState().status === 'ready-for-preview') {
          current = identityAtApply(input);
          await runtime.controller.apply();
        }
        result = mapPlanBStateToEvaluationResult(runtime.controller.getState());
      } finally {
        input.signal.removeEventListener('abort', cancel);
        if (!isGraphBuilderTerminalViewState(runtime.controller.getState())) {
          await runtime.controller.discard();
        }
      }
    } catch {
      input.signal.throwIfAborted();
      result = { outcome: 'failed', diagnostics: [{ code: 'evaluation-adapter-error', severity: 'error' }] };
    }

    return {
      ...result,
      cancellationRequested,
      ...takeTrialCollection(trialCollector, seenProviderAttemptIds, policyInputs),
    };
  };
}

function mapPlanBStateToEvaluationResult(state: GraphBuilderSessionViewState): GraphBuilderEvaluationAdapterResult {
  if (state.status === 'awaiting-user') {
    return { outcome: 'clarified' };
  }
  if (!isGraphBuilderTerminalViewState(state)) {
    return {
      outcome: 'failed',
      diagnostics: [{ code: `unexpected-${state.status}`, severity: 'error' }],
    };
  }

  switch (state.result.status) {
    case 'no-change':
      return { outcome: 'no-change', answer: state.result.summary };
    case 'committed':
      return {
        outcome: 'success',
        diagnostics: state.retainedPreview ? evaluationDiagnostics(state.retainedPreview.diagnostics) : [],
      };
    case 'cannot-complete':
      return {
        outcome: 'unsupported',
        diagnostics: [{ code: state.result.code, severity: 'info' }],
      };
    case 'canceled':
    case 'discarded':
      return { outcome: 'canceled' };
    case 'conflicted':
      return {
        outcome: 'conflicted',
        conflict: { baseChanged: true, commitRejected: true },
      };
    case 'failed':
      return {
        outcome: 'failed',
        diagnostics: evaluationDiagnostics(state.result.diagnostics),
      };
    case 'budget-exhausted':
      return {
        outcome: 'failed',
        diagnostics: [
          ...evaluationDiagnostics(state.result.diagnostics),
          { code: 'budget-exhausted', severity: 'error' },
        ],
      };
    case 'expired':
      return {
        outcome: 'failed',
        diagnostics: [{ code: 'session-expired', severity: 'error' }],
      };
  }
}

function evaluationDiagnostics(
  diagnostics: readonly GraphDiagnostic[],
): NonNullable<GraphBuilderEvaluationAdapterResult['diagnostics']> {
  return diagnostics.map((diagnostic) => ({
    code: diagnostic.ruleId,
    severity: diagnostic.severity,
  }));
}

function identityAtApply(input: GraphBuilderEvaluationAdapterInput): GraphBuilderBaseIdentity {
  const { project } = input.materialization;
  // Simulate a concurrent editor change separately from the builder's writes.
  return createEvaluationBaseIdentity(
    input,
    input.fixture.expectation.gates.conflictProtection
      ? { ...project, metadata: { ...project.metadata, title: project.metadata.title + ' (external edit)' } }
      : project,
  );
}

function createEvaluationBaseIdentity(
  input: GraphBuilderEvaluationAdapterInput,
  project = input.materialization.project,
): GraphBuilderBaseIdentity {
  const projectCanonicalIdentity = canonicalGraphBuilderAuthoringStringify(project);
  const referencedProjectsCanonicalIdentity = canonicalGraphBuilderAuthoringStringify(
    input.materialization.referencedProjects,
  );
  const registryContractCanonicalIdentity = canonicalGraphBuilderAuthoringStringify({
    nodeTypes: [...input.materialization.registry.getNodeTypes()].sort(),
    safeSettingsAdapters: Object.keys(input.materialization.safeSettingsAdapters).sort(),
  });
  const projectId = input.materialization.project.metadata.id;
  if (!projectId) {
    throw new Error(`Evaluation fixture "${input.fixture.id}" has no project ID.`);
  }

  return {
    activeGraphId: input.materialization.activeGraphId,
    editorRevision: 0,
    policyConfigFingerprint: hashCanonicalGraphBuilderValue({
      mode: 'evaluation',
      resultSlot: input.resultSlot,
    }),
    projectCanonicalIdentity,
    projectFingerprint: hashGraphBuilderString(projectCanonicalIdentity),
    projectId,
    protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
    referencedProjectsCanonicalIdentity,
    referencedProjectsFingerprint: hashGraphBuilderString(referencedProjectsCanonicalIdentity),
    registryContractCanonicalIdentity,
    registryContractFingerprint: hashGraphBuilderString(registryContractCanonicalIdentity),
    validationRulesVersion: GRAPH_BUILDER_VALIDATION_RULES_VERSION,
  };
}

function isSyntheticTransientCanvas(input: GraphBuilderEvaluationAdapterInput): boolean {
  const graph = input.materialization.project.graphs[input.materialization.activeGraphId];
  return graph?.nodes.length === 0 && graph.connections.length === 0;
}

function forwardAbort(source: AbortSignal, target: AbortController): () => void {
  const abort = (): void => target.abort(source.reason);
  if (source.aborted) {
    abort();
    return () => undefined;
  }
  source.addEventListener('abort', abort, { once: true });
  return () => source.removeEventListener('abort', abort);
}

const EMPTY_TRIAL_COLLECTOR: GraphBuilderEvaluationTrialCollector = Object.freeze({
  requiredAuditSurfaceKinds: [],
  takeAuditedSurfaces: () => [],
  takeProviderAttempts: () => [],
});

function createTrialCollector(
  factory: ((input: GraphBuilderEvaluationAdapterInput) => GraphBuilderEvaluationTrialCollector) | undefined,
  input: GraphBuilderEvaluationAdapterInput,
  usedCollectors: WeakSet<object>,
): GraphBuilderEvaluationTrialCollector {
  if (!factory) {
    return EMPTY_TRIAL_COLLECTOR;
  }
  const collector = factory(input);
  if (usedCollectors.has(collector)) {
    throw new Error('Graph Builder evaluation trial collectors must not be reused across fixture trials.');
  }
  usedCollectors.add(collector);
  return collector;
}

function takeTrialCollection(
  collector: GraphBuilderEvaluationTrialCollector,
  seenProviderAttemptIds: Set<string>,
  sourceInputs: readonly GraphBuilderEvaluationAuditSurface[],
) {
  const providerAttempts = cloneDeep(collector.takeProviderAttempts());
  for (const attempt of providerAttempts) {
    if (seenProviderAttemptIds.has(attempt.attemptId)) {
      throw new Error(`Provider attempt "${attempt.attemptId}" was returned by more than one evaluation trial.`);
    }
    seenProviderAttemptIds.add(attempt.attemptId);
  }
  return {
    providerAttempts,
    requiredAuditSurfaceKinds: collector.requiredAuditSurfaceKinds,
    auditedSurfaces: [...sourceInputs, ...collector.takeAuditedSurfaces()],
  };
}
