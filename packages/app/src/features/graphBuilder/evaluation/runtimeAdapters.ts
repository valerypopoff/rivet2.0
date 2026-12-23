import {
  deserializeProject,
  serializeProject,
  type NodeGraph,
  type GraphId,
  type NodeId,
} from '@valerypopoff/rivet2-core';
import { cloneDeep, isEqual } from 'lodash-es';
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
import { parseGraphBuilderExamples, type GraphBuilderExampleResult } from '../exampleContracts.js';
import { checkExamples } from '../exampleVerification.js';
import { createGraphBuilderSessionRuntime } from '../sessionRuntime.js';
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
import type { GraphBuilderEditScope } from '../editScope.js';
import type { GraphBuilderPolicyReservation } from '../policyUsage.js';
import type { GraphBuilderProviderAttempt } from './contracts.js';

export type GraphBuilderEvaluationPolicyExecutor = (
  turn: GraphBuilderPolicyTurn,
  context: Readonly<{
    fixture: GraphBuilderEvaluationAdapterInput['fixture'];
    trial: number;
    abortSignal: AbortSignal;
    reportActivity: () => void;
    onDispatch: (reservation: GraphBuilderPolicyReservation) => void;
  }>,
) => Promise<GraphBuilderPolicyExecutionResult>;

export type GraphBuilderEvaluationTrialCollector = Readonly<{
  requiredAuditSurfaceKinds?: readonly ('log' | 'recording')[];
  takeAuditedSurfaces(): readonly GraphBuilderEvaluationAuditSurface[];
  takeProviderAttempts(): readonly GraphBuilderProviderAttempt[];
}>;

export type CreateGraphBuilderEvaluationAdapterOptions = Readonly<{
  createTrialCollector?: (input: GraphBuilderEvaluationAdapterInput) => GraphBuilderEvaluationTrialCollector;
  executePolicy: GraphBuilderEvaluationPolicyExecutor;
}>;

/**
 * Runs checked fixtures through the same host runtime factory as the
 * editor. The policy executor is explicit so normal tests can
 * use deterministic scripted decisions while credentialed evaluation can use
 * the real policy runner.
 */
export function createGraphBuilderEvaluationAdapter(
  options: CreateGraphBuilderEvaluationAdapterOptions,
): GraphBuilderEvaluationAdapter {
  const usedCollectors = new WeakSet<object>();
  const seenProviderAttemptIds = new Set<string>();
  return async (input) => {
    const trialCollector = createTrialCollector(options.createTrialCollector, input, usedCollectors);
    const policyInputs: GraphBuilderEvaluationAuditSurface[] = [];
    const refinementResults: GraphBuilderExampleResult[] = [];
    const inspection = { reads: 0, bytes: 0 };
    let cancellationRequested = false;
    let result: GraphBuilderEvaluationAdapterResult;
    const { materialization } = input;
    const initial = materialization.project;
    const reopen = input.fixture.conversation?.[0]?.action === 'reopen';
    let saved: NodeGraph | undefined;
    const originalDiagnostics: GraphDiagnostic[] = [];
    try {
      const startSession = (request: string) => {
        const base = createEvaluationBaseIdentity(input);
        let current = base;
        return createGraphBuilderSessionRuntime({
          editScope: evaluationScope(input),
          selectedNodeIds: input.fixture.scope?.selection as NodeId[] | undefined,
          authoringProject: cloneDeep(input.materialization.project),
          base,
          commit: ({ draft, draftRevision, summary }) => {
            current = identityAtApply(input);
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
          executePolicy: async (turn, abortSignal, reportActivity, onDispatch) => {
            if (input.fixture.scope && turn.contextResults.length) {
              inspection.reads += turn.contextResults.length;
              inspection.bytes += new TextEncoder().encode(JSON.stringify(turn.contextResults)).length;
            }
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
              onDispatch,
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
          request,
          examples: parseGraphBuilderExamples(input.fixture.localExamples ?? ''),
          safeSettingsAdapters: input.materialization.safeSettingsAdapters,
          verifyIdentity: () => ({
            matches: graphBuilderBaseIdentityMatches(base, current),
            currentFingerprint: current.projectFingerprint,
          }),
        });
      };
      let runtime = startSession(input.fixture.request);
      const cancel = () => void runtime.controller.cancel();
      input.signal.addEventListener('abort', cancel, { once: true });
      try {
        await runtime.controller.start();
        let state = runtime.controller.getState();
        let missedStep: string | undefined;
        for (const step of input.fixture.conversation ?? []) {
          if (step.action === 'answer' && state.status === 'awaiting-user') {
            await runtime.controller.resume(state.resumeToken, step.text);
          } else if (
            step.action !== 'answer' &&
            state.status === 'ready-for-preview' &&
            (step.action === 'reopen' || state.preview.canRefine)
          ) {
            // Grade the actual persisted graph before making a fresh session.
            // Neither grading data nor the first conversation crosses that boundary.
            if (step.action === 'reopen') {
              originalDiagnostics.push(...state.preview.diagnostics);
              await runtime.controller.apply();
              if (runtime.controller.getState().status !== 'committed') {
                missedStep = 'initial-apply-failed';
                break;
              }
              saved = reopenActiveGraph(input);
            }
            const { graphs } = step.action === 'reopen' ? materialization.project : runtime.getDraft();
            const results = await checkExamples(
              graphs[input.materialization.activeGraphId]!,
              step.before,
              input.signal,
              { graphs, requireFullTree: false },
            );
            refinementResults.push(...results);
            if (results.some((status) => status !== 'passed')) {
              missedStep = 'initial-draft-failed';
              break;
            }
            if (step.action === 'reopen') {
              input.signal.throwIfAborted();
              runtime = startSession(step.text);
              await runtime.controller.start();
            } else await runtime.controller.refine(step.text);
          } else {
            missedStep = 'expected-' + step.action;
            break;
          }
          state = runtime.controller.getState();
          if (state.status === 'ready-for-preview' && state.refinementIssue) {
            missedStep = 'refinement-failed';
            break;
          }
        }
        if (
          state.status === 'ready-for-preview' &&
          input.fixture.localExamples &&
          state.preview.examples?.status !== 'passed'
        ) {
          missedStep ??= 'local-examples-unverified';
        }
        if (missedStep) {
          result = { outcome: 'failed', diagnostics: [{ code: missedStep, severity: 'error' }] };
        } else if (state.status === 'ready-for-preview') {
          await runtime.controller.apply();
          const applied = mapSessionToEvaluationResult(runtime.controller.getState());
          if (saved && applied.outcome === 'success' && !sameStructure(saved, reopenActiveGraph(input))) {
            result = { outcome: 'failed', diagnostics: [{ code: 'reopened-structure-changed', severity: 'error' }] };
          } else
            result = {
              ...applied,
              designChecked: state.preview.delta.graphDeltas.length > 0,
              diagnostics: [
                ...(applied.diagnostics ?? []),
                ...evaluationDiagnostics([...originalDiagnostics, ...state.preview.diagnostics]),
              ],
            };
        } else {
          result = mapSessionToEvaluationResult(state);
        }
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
    if (reopen && result.outcome !== 'success') materialization.project = initial;
    return {
      ...result,
      ...(reopen && { reopened: !!saved && result.outcome === 'success' }),
      cancellationRequested,
      ...(input.fixture.scope && { inspection }),
      refinementResults,
      ...takeTrialCollection(trialCollector, seenProviderAttemptIds, policyInputs),
    };
  };
}

function reopenActiveGraph({ materialization }: GraphBuilderEvaluationAdapterInput) {
  const source = serializeProject(materialization.project);
  if (typeof source !== 'string') throw new Error('Expected a serialized project');
  const [project] = deserializeProject(source);
  const id = materialization.activeGraphId;
  const graph = project.graphs[id];
  if (!graph || graph.metadata?.id !== id) throw new Error('Missing workflow after reopening');
  // Keep the synthetic host and its unrelated project state intact.
  materialization.project = { ...materialization.project, graphs: { ...materialization.project.graphs, [id]: graph } };
  return graph;
}

// These follow-ups explicitly require an in-place change to settings only.
function sameStructure(before: NodeGraph, after: NodeGraph) {
  const structure = (graph: NodeGraph) => ({
    nodes: graph.nodes.map(({ data, ...node }) =>
      node.type === 'graphInput' || node.type === 'graphOutput' ? { ...node, data } : node,
    ),
    connections: graph.connections,
  });
  return isEqual(structure(before), structure(after));
}

function evaluationScope({ fixture, materialization }: GraphBuilderEvaluationAdapterInput): GraphBuilderEditScope {
  const scope = fixture.scope;
  if (scope) {
    const readGraphIds = scope.read as GraphId[];
    if (scope.selectedOnly) return { kind: 'selected-nodes', nodeIds: scope.selection as NodeId[], readGraphIds };
    const grant = { readGraphIds, allowCreateGraphs: scope.create };
    return scope.write.length
      ? { kind: 'additional-graphs', graphIds: scope.write as GraphId[], ...grant }
      : { kind: 'current-graph', ...grant };
  }
  if (fixture.capability === 'multi-graph-edit')
    return {
      kind: 'additional-graphs',
      graphIds: (Object.keys(materialization.project.graphs) as GraphId[]).filter(
        (id) => id !== materialization.activeGraphId,
      ),
    };
  return { kind: 'current-graph', allowCreateGraphs: fixture.capability === 'workflow-tree' };
}

function mapSessionToEvaluationResult(state: GraphBuilderSessionViewState): GraphBuilderEvaluationAdapterResult {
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
      return { outcome: 'success' };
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
