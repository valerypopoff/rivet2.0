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
import type { GraphBuilderAuthoringProject as AuthoringProject } from '../../domain/graphBuilder/index.js';
import type { GraphBuilderProjectDataManifestEntry } from './editorSnapshot.js';
import { createEvaluationVerifier, verifyExamples } from './exampleVerification.js';
import type { GraphBuilderExample } from './exampleContracts.js';
import type { GraphReview } from './graphReview.js';
import { GRAPH_BUILDER_POLICY_VERSION } from './policyManifest.js';
import { createGraphBuilderReadExecutor } from './readExecutor.js';
import { GraphBuilderSessionController, type GraphBuilderSessionControllerOptions } from './sessionController.js';
import { createVirtualGraphWorkspace } from './virtualGraphWorkspace.js';

export type CreateGraphBuilderSessionRuntimeOptions = Pick<
  GraphBuilderSessionControllerOptions,
  'base' | 'commit' | 'executePolicy' | 'limits' | 'metricsSink' | 'request' | 'sessionId' | 'verifyIdentity'
> & {
  editScope?: GraphBuilderEditScope;
  /** Preserve the editor selection as context when the developer grants broader access. */
  selectedNodeIds?: readonly NodeId[];
  isFrozen?: (graphId: GraphId, nodeId: NodeId) => boolean;
  authoringPreferences?: Readonly<{
    applyDefaultNodeColors: boolean;
  }>;
  authoringProject: AuthoringProject;
  mutableBoundaryGraphIds?: readonly GraphId[];
  policyVersion?: string;
  projectDataManifest?: readonly GraphBuilderProjectDataManifestEntry[];
  referencedProjects: Record<ProjectId, Project>;
  registry: NodeRegistration<any, any>;
  examples?: readonly (GraphBuilderExample & { graphId?: GraphId })[];
  /** The editor also protects original outputs without explicit expectations. */
  compareOriginal?: boolean;
  safeSettingsAdapters?: Readonly<Record<string, GraphBuilderNodeAuthoringAdapter>>;
};

export type GraphBuilderSessionRuntime = Readonly<{
  controller: GraphBuilderSessionController;
  getDraft(): AuthoringProject;
  getDraftRevision(): number;
  getReviewGraph(graphId: GraphId, revision: number, lastEdit?: boolean): GraphReview | undefined;
}>;

/**
 * Constructs the host-owned Graph Builder runtime without React, Jotai, credentials,
 * or provider selection. Production and evaluation both use this seam; callers
 * own policy transport, current-identity checks, and the authoritative commit.
 */
export function createGraphBuilderSessionRuntime(
  options: CreateGraphBuilderSessionRuntimeOptions,
): GraphBuilderSessionRuntime {
  const { activeGraphId } = options.base;
  const scope = captureGraphBuilderEditScope(
    options.authoringProject,
    activeGraphId,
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
    graphPorts: (project, graphId) => semantics.graphPorts(project, graphId),
    normalizeCandidate: ({ base, candidate, changedGraphIds, current, composition }) =>
      semantics.normalizeCandidate({
        base: current,
        layoutBase: base,
        original: options.authoringProject,
        composition,
        project: candidate,
        changedGraphIds,
      }),
    validateCandidate: ({ base, candidate, changedGraphIds, helperIds }) =>
      semantics.validateCandidate({
        allowExistingIssues: true,
        base,
        helperIds,
        candidate,
        changedGraphIds,
      }),
  });

  const initialDiagnostics = semantics.validateCandidate({
    allowExistingIssues: true,
    base: options.authoringProject,
    candidate: options.authoringProject,
    changedGraphIds: [activeGraphId],
  }).diagnostics;
  const readExecutor = createGraphBuilderReadExecutor({
    activeGraphId,
    projectDataManifest: options.projectDataManifest,
    catalog,
    semantics,
    workspace,
    getDiagnostics: () => controller.getPolicyDiagnostics(),
  });

  // Creating or editing a helper advances the revision while Main is still empty.
  // These static templates can be reused until the active canvas has nodes.
  const starterTemplates =
    scope.access(activeGraphId) === 'editable' && options.authoringProject.graphs[activeGraphId]?.nodes.length === 0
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
      const context = workspace.getPolicyWorkspaceContext(activeGraphId, options.projectDataManifest?.length);
      return starterTemplates.length && context.overview.nodeCount === 0 ? { ...context, starterTemplates } : context;
    },
    read: (readRequest, readContext) => readExecutor.execute(readRequest, readContext),
    executePolicy: options.executePolicy,
    verifyExamples: !examples
      ? undefined
      : options.compareOriginal
        ? createEvaluationVerifier(options.authoringProject.graphs, activeGraphId, examples)
        : (draft, signal) => verifyExamples(draft.graphs[activeGraphId]!, examples, signal, draft.graphs),
    validateDraft: (draft) =>
      semantics.validateForPreview({
        activeGraphId,
        selectedNodeIds: scope.allowRestructuring
          ? [...options.authoringProject.graphs[activeGraphId]!.nodes, ...draft.graphs[activeGraphId]!.nodes]
              .map((node) => node.id)
              .filter(scope.isSelected)
          : options.selectedNodeIds,
        canReadGraph: (id) => workspace.access(id) !== 'interface-only',
        isFrozen: options.isFrozen,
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
    getDraft: () => workspace.getDraft(),
    getDraftRevision: () => workspace.getDraftRevision(),
  };
}
