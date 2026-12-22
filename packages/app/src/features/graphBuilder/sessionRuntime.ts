import {
  type GraphId,
  type NodeId,
  type NodeRegistration,
  type Project,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import { createAppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import { createGraphBuilderAuthoringCatalog, type GraphBuilderNodeAuthoringAdapter } from './authoringCatalog.js';
import { captureGraphBuilderEditScope, type GraphBuilderEditScope } from './editScope.js';
import type { GraphBuilderCommitOutcome } from './editorGateway.js';
import type { GraphBuilderProjectDataManifestEntry } from './editorSnapshot.js';
import { composeGraphs } from './composition.js';
import { verifyExamples } from './exampleVerification.js';
import type { GraphBuilderExample } from './exampleContracts.js';
import type { GraphReview } from './graphReview.js';
import type { GraphBuilderBaseIdentity } from './identity.js';
import { GRAPH_BUILDER_POLICY_VERSION } from './policyManifest.js';
import { createGraphBuilderReadExecutor } from './readExecutor.js';
import {
  GraphBuilderSessionController,
  type GraphBuilderMetricsSink,
  type GraphBuilderPolicyExecutionResult,
  type GraphBuilderPolicyTurn,
  type GraphBuilderSessionLimits,
} from './sessionController.js';
import { createVirtualGraphWorkspace } from './virtualGraphWorkspace.js';

type AuthoringProject = Omit<Project, 'data'>;

export type CreateGraphBuilderSessionRuntimeOptions = {
  activeGraphId: GraphId;
  editScope?: GraphBuilderEditScope;
  /** Preserve the editor selection as context when the developer grants broader access. */
  selectedNodeIds?: readonly NodeId[];
  authoringPreferences?: Readonly<{
    applyDefaultNodeColors: boolean;
  }>;
  authoringProject: AuthoringProject;
  base: GraphBuilderBaseIdentity;
  commit(input: { draft: AuthoringProject; draftRevision: number; summary: string }): GraphBuilderCommitOutcome;
  executePolicy(
    turn: GraphBuilderPolicyTurn,
    abortSignal: AbortSignal,
    reportActivity: () => void,
  ): Promise<GraphBuilderPolicyExecutionResult>;
  limits?: Partial<GraphBuilderSessionLimits>;
  metricsSink?: GraphBuilderMetricsSink;
  mutableBoundaryGraphIds?: readonly GraphId[];
  policyVersion?: string;
  projectDataManifest?: readonly GraphBuilderProjectDataManifestEntry[];
  referencedProjects: Record<ProjectId, Project>;
  registry: NodeRegistration<any, any>;
  request: string;
  examples?: readonly GraphBuilderExample[];
  safeSettingsAdapters?: Readonly<Record<string, GraphBuilderNodeAuthoringAdapter>>;
  sessionId?: string;
  verifyIdentity(): {
    matches: boolean;
    currentFingerprint: string;
  };
};

export type GraphBuilderSessionRuntime = Readonly<{
  controller: GraphBuilderSessionController;
  getDraft(): AuthoringProject;
  getDraftRevision(): number;
  getReviewGraph(graphId: GraphId, revision: number): GraphReview | undefined;
}>;

/**
 * Constructs the host-owned Graph Builder runtime without React, Jotai, credentials,
 * or provider selection. Production and evaluation both use this seam; callers
 * own policy transport, current-identity checks, and the authoritative commit.
 */
export function createGraphBuilderSessionRuntime(
  options: CreateGraphBuilderSessionRuntimeOptions,
): GraphBuilderSessionRuntime {
  const scope = captureGraphBuilderEditScope(
    options.authoringProject,
    options.activeGraphId,
    options.editScope,
    options.selectedNodeIds,
  );
  const catalog = createGraphBuilderAuthoringCatalog({
    registry: options.registry,
    project: options.authoringProject,
    referencedProjects: options.referencedProjects,
    safeSettingsAdapters: options.safeSettingsAdapters,
    authoringPreferences: options.authoringPreferences,
  });
  const semantics = createAppGraphBuilderAuthoringSemantics({
    registry: options.registry,
    catalog,
    referencedProjects: options.referencedProjects,
    // Existing graph interfaces remain stable so an edit cannot silently
    // invalidate callers. The virtual workspace may add new optional surface
    // to any graph; only transient canvases retain fully mutable boundaries.
    additiveBoundaryGraphIds: Object.keys(options.authoringProject.graphs) as GraphId[],
    mutableBoundaryGraphIds: options.mutableBoundaryGraphIds,
  });
  const workspace = createVirtualGraphWorkspace({
    scope,
    project: options.authoringProject,
    compose: (project, graphs, resolve) => composeGraphs(project, graphs, resolve, catalog, semantics),
    resolvePorts: (project, graphId, nodeId) => semantics.resolveRichPorts({ project, graphId, nodeId }),
    normalizeCandidate: ({ base, candidate, changedGraphIds, current }) =>
      semantics.normalizeCandidate({
        base: current,
        layoutBase: base,
        project: candidate,
        changedGraphIds,
      }),
    validateCandidate: ({ base, candidate, changedGraphIds, helperIds }) =>
      semantics.validateCandidate({
        allowExistingWireIssues: true,
        base,
        helperIds,
        candidate,
        changedGraphIds,
      }),
  });

  const initialDiagnostics = semantics.validateCandidate({
    allowExistingWireIssues: true,
    base: options.authoringProject,
    candidate: options.authoringProject,
    changedGraphIds: [options.activeGraphId],
  }).diagnostics;
  const getDraft = () => workspace.getDraft();
  const getDraftRevision = () => workspace.getDraftRevision();
  const readExecutor = createGraphBuilderReadExecutor({
    activeGraphId: options.activeGraphId,
    projectDataManifest: options.projectDataManifest,
    catalog,
    semantics,
    getDraft,
    getDraftRevision,
    getDiagnostics: () => controller.getDiagnostics(),
    nodeResources: () => workspace.nodeResources(options.activeGraphId),
    graphAccess: workspace.access.bind(workspace),
    readVirtualDocument: ({ path, startLine, lineCount, startOffset }) =>
      workspace.readDocument(path, startLine, lineCount, startOffset),
  });

  // Creating or editing a helper advances the revision while Main is still empty.
  // These static templates can be reused until the active canvas has nodes.
  const starterTemplates =
    scope.access(options.activeGraphId) === 'editable' &&
    options.authoringProject.graphs[options.activeGraphId]?.nodes.length === 0
      ? readExecutor.getStarterTemplates(
          ['graphInput', 'graphOutput', 'text', 'number', 'boolean', 'compare', 'ifElse'].filter(
            (type) => !options.registry.getPluginFor(type),
          ),
        )
      : [];
  const examples = options.examples?.length ? structuredClone(options.examples) : undefined;
  const controller: GraphBuilderSessionController = new GraphBuilderSessionController({
    sessionId: options.sessionId,
    request: options.request,
    base: options.base,
    policyVersion: options.policyVersion ?? GRAPH_BUILDER_POLICY_VERSION,
    kernel: workspace,
    initialDiagnostics,
    buildWorkspaceContext: () => {
      const context = workspace.getPolicyWorkspaceContext(options.activeGraphId, options.projectDataManifest?.length);
      return starterTemplates.length && context.overview.nodeCount === 0 ? { ...context, starterTemplates } : context;
    },
    read: (readRequest, readContext) => readExecutor.execute(readRequest, readContext),
    executePolicy: options.executePolicy,
    verifyExamples: examples
      ? (draft, signal) => verifyExamples(draft.graphs[options.activeGraphId]!, examples, signal, draft.graphs)
      : undefined,
    validateDraft: (draft) =>
      semantics.validateForPreview({
        activeGraphId: options.activeGraphId,
        selectedNodeIds: options.selectedNodeIds,
        base: workspace.getValidationBase(),
        helperIds: workspace.helperIds(),
        candidate: draft,
        changedGraphIds: workspace.getProjectDraftDelta().graphDeltas.map((delta) => delta.graphId as GraphId),
      }),
    verifyIdentity: options.verifyIdentity,
    commit: (input) => {
      if (!workspace.permits(input.draft)) throw new Error('Draft changes exceed the authorized edit scope.');
      return options.commit(input);
    },
    limits: options.limits,
    metricsSink: options.metricsSink,
  });

  return {
    controller,
    getReviewGraph: workspace.getReviewGraph.bind(workspace),
    getDraft,
    getDraftRevision,
  };
}
