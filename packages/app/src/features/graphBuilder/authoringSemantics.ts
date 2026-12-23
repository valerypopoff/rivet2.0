import {
  compileDataBusTopology,
  NODE_PREFAB_INSTANCE_TYPE,
  resolveNodePrefabInstance,
  type ChartNode,
  type GraphId,
  type NodeConnection,
  type NodeId,
  type NodeInputDefinition,
  type NodeOutputDefinition,
  type NodeRegistration,
  type Project,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import { cloneDeep } from 'lodash-es';
import {
  GRAPH_BUILDER_LIMITS,
  type GraphBuilderAuthoringProject,
  type GraphDiagnostic,
  type GraphValidationResult,
  compareGraphBuilderStrings,
  graphBuilderStringTupleKey,
  graphBuilderConnectionKey,
  toBoundedGraphBuilderIdentifier,
} from '../../domain/graphBuilder/index.js';
import { getAsyncBranchTopologyViolation } from '../../domain/graphEditing/connectionValidation.js';
import { getPortCompatibilityStatus } from '../../domain/graphEditing/portCompatibility.js';
import type { GraphBuilderAuthoringCatalogSnapshot } from './authoringCatalog.js';
import { reviewImpact } from './impactReview.js';
import { reviewGraphDesign, verifyDraftGraph } from './draftVerification.js';
import { layoutGraphBuilderCreatedNodes } from './deterministicGraphLayout.js';
import { checkHelperGraphs, checkNewCallCycles, discoverGraphCalls } from './helperGraphs.js';
import { reviewCallers } from './callerReview.js';
import { boundaryIdentity } from './editScope.js';
import { composeGraphConnections, composeGraphNodes, type GraphComposition } from './composition.js';
import { prepareGraphBuilderNodeEdits } from './nodeEdits.js';

const RULES_VERSION = 'graph-builder-authoring-v2';

export type CreateGraphBuilderAuthoringSemanticsOptions = {
  registry: NodeRegistration<any, any>;
  catalog: GraphBuilderAuthoringCatalogSnapshot;
  referencedProjects: Record<ProjectId, Project>;
  /**
   * Graphs where Graph Builder may add new inputs or outputs while preserving
   * every boundary node captured in the base project.
   */
  additiveBoundaryGraphIds?: readonly GraphId[];
  /**
   * Graphs that were captured as transient empty canvases may author their
   * initial boundary over several patch batches, including revising a boundary
   * added earlier in the same private draft.
   */
  mutableBoundaryGraphIds?: readonly GraphId[];
};

type RichResolvedNodePorts = {
  inputs: readonly NodeInputDefinition[];
  outputs: readonly NodeOutputDefinition[];
};

function diagnostic(input: {
  key: string;
  ruleId: string;
  message: string;
  graphId?: string;
  nodeId?: string;
  portId?: string;
  verification?: 'verified' | 'unverified';
}): GraphDiagnostic {
  return {
    diagnosticKey: toBoundedGraphBuilderIdentifier(input.key),
    ruleId: input.ruleId,
    rulesVersion: RULES_VERSION,
    severity: 'error',
    verification: input.verification ?? 'verified',
    message: input.message.slice(0, GRAPH_BUILDER_LIMITS.maxDiagnosticMessageLength),
    ...(input.graphId ? { graphId: input.graphId } : {}),
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.portId ? { portId: toBoundedGraphBuilderIdentifier(input.portId) } : {}),
  };
}

function validation(diagnostics: readonly GraphDiagnostic[]): GraphValidationResult {
  // Advisories and repeated errors must never crowd a blocker out of the bounded result.
  const unique = new Map<string, GraphDiagnostic>();
  for (const entry of diagnostics) {
    if (!unique.has(entry.diagnosticKey) || entry.severity === 'error') unique.set(entry.diagnosticKey, entry);
  }
  const priority = { error: 0, warning: 1, info: 2 };
  const bounded = [...unique.values()]
    .sort((a, b) => priority[a.severity] - priority[b.severity])
    .slice(0, GRAPH_BUILDER_LIMITS.maxArrayItems);
  // Long port names can exceed the portable byte limit even below the item
  // limit. Retain the most important findings, including at least one error.
  if (bounded.length > 1) {
    const encoder = new TextEncoder();
    let remaining = GRAPH_BUILDER_LIMITS.maxPortableBytes - 128;
    for (const [i, d] of bounded.entries()) {
      remaining -= encoder.encode(JSON.stringify([d, d.diagnosticKey])).length;
      if (remaining < 0) {
        bounded.length = i;
        break;
      }
    }
  }
  return {
    completeness: diagnostics.some((d) => d.severity === 'error' && d.verification === 'unverified')
      ? 'incomplete'
      : 'complete',
    diagnostics: bounded,
    blockingDiagnosticKeys: bounded.filter((entry) => entry.severity === 'error').map((entry) => entry.diagnosticKey),
  };
}

function toNodesById(nodes: readonly ChartNode[]): Record<NodeId, ChartNode> {
  const result = Object.create(null) as Record<NodeId, ChartNode>;
  for (const node of nodes) {
    result[node.id] = node;
  }
  return result;
}

function getEffectiveNode(project: GraphBuilderAuthoringProject, node: ChartNode): ChartNode {
  if (node.type !== NODE_PREFAB_INSTANCE_TYPE) {
    return node;
  }
  const resolved = resolveNodePrefabInstance(project as Project, node);
  if (resolved.type === NODE_PREFAB_INSTANCE_TYPE) {
    throw new Error(`Linked library node "${node.id}" has no usable source.`);
  }
  return resolved;
}

function getEffectiveNodesById(
  project: GraphBuilderAuthoringProject,
  nodes: readonly ChartNode[],
): Record<NodeId, ChartNode> {
  const result = Object.create(null) as Record<NodeId, ChartNode>;
  for (const node of nodes) {
    try {
      result[node.id] = getEffectiveNode(project, node);
    } catch {
      result[node.id] = node;
    }
  }
  return result;
}

export class AppGraphBuilderAuthoringSemantics {
  readonly #registry: NodeRegistration<any, any>;
  readonly #catalog: GraphBuilderAuthoringCatalogSnapshot;
  readonly #referencedProjects: Record<ProjectId, Project>;
  readonly #additiveBoundaryGraphIds: ReadonlySet<GraphId>;
  readonly #mutableBoundaryGraphIds: ReadonlySet<GraphId>;

  constructor(options: CreateGraphBuilderAuthoringSemanticsOptions) {
    this.#registry = options.registry;
    this.#catalog = options.catalog;
    this.#referencedProjects = cloneDeep(options.referencedProjects);
    this.#additiveBoundaryGraphIds = new Set(options.additiveBoundaryGraphIds ?? []);
    this.#mutableBoundaryGraphIds = new Set(options.mutableBoundaryGraphIds ?? []);
  }

  normalizeCandidate(input: {
    base: GraphBuilderAuthoringProject;
    project: GraphBuilderAuthoringProject;
    layoutBase?: GraphBuilderAuthoringProject;
    composition?: GraphComposition;
    changedGraphIds: readonly GraphId[];
  }): GraphBuilderAuthoringProject {
    const project = cloneDeep(input.project);
    const changed = [...new Set(input.changedGraphIds)].sort();
    if (input.composition) composeGraphNodes(project, input.composition, this.#catalog);
    for (const graphId of changed) {
      const before = input.base.graphs[graphId];
      const candidate = project.graphs[graphId];
      if (!before || !candidate) continue;
      if (!input.composition) this.#catalog.validateDocumentEdits(before, candidate, project);
      prepareGraphBuilderNodeEdits(before, candidate, this.#registry);
    }
    if (input.composition) composeGraphConnections(project, input.composition, this);
    for (const graphId of changed) {
      const before = input.base.graphs[graphId];
      const candidate = project.graphs[graphId];
      if (!before || !candidate) continue;
      layoutGraphBuilderCreatedNodes(input.layoutBase?.graphs[graphId] ?? before, candidate, (nodeId) =>
        this.resolveRichPorts({ project, graphId, nodeId }),
      );
    }
    return project;
  }

  validateCandidate(input: {
    /** Only transactional edits may retain equivalent, fully diagnosed defects. */
    allowExistingIssues?: boolean;
    helperIds?: readonly GraphId[];
    base: GraphBuilderAuthoringProject;
    candidate: GraphBuilderAuthoringProject;
    changedGraphIds: readonly GraphId[];
  }): GraphValidationResult {
    const diagnostics: GraphDiagnostic[] = [];

    if (
      !deepEqual(input.base.metadata, input.candidate.metadata) ||
      !deepEqual(input.base.plugins, input.candidate.plugins) ||
      !deepEqual(input.base.references, input.candidate.references) ||
      !deepEqual(input.base.nodePrefabs, input.candidate.nodePrefabs) ||
      !deepEqual(input.base.uiGraphs, input.candidate.uiGraphs) ||
      graphBuilderStringTupleKey(...Object.keys(input.base.graphs).sort(compareGraphBuilderStrings)) !==
        graphBuilderStringTupleKey(...Object.keys(input.candidate.graphs).sort(compareGraphBuilderStrings))
    ) {
      diagnostics.push(
        diagnostic({
          key: 'candidate:project-boundary-changed',
          ruleId: 'project-shell-identity',
          message:
            'Graph Builder may mutate graph contents only; project resources and graph identities must remain unchanged.',
        }),
      );
    }

    const touchedGraphIds = [...new Set(input.changedGraphIds)].sort();
    for (const graphIdValue of touchedGraphIds) {
      const graphId = graphIdValue as GraphId;
      const graph = input.candidate.graphs[graphId];
      const baseGraph = input.base.graphs[graphId];
      if (!graph || !baseGraph) {
        diagnostics.push(
          diagnostic({
            key: `candidate:missing-graph:${graphId}`,
            ruleId: 'graph-existence',
            graphId,
            message: 'The touched graph must exist in both the base and candidate projects.',
          }),
        );
        continue;
      }

      if (!deepEqual(graph.metadata, baseGraph.metadata)) {
        diagnostics.push(
          diagnostic({
            key: `candidate:graph-metadata:${graphId}`,
            ruleId: 'graph-boundary-identity',
            graphId,
            message: 'Graph metadata and boundary identity cannot be changed by Graph Builder patches.',
          }),
        );
      }

      const baseNodesById = toNodesById(baseGraph.nodes);
      const candidateNodesById = toNodesById(graph.nodes);
      const boundaryIsMutable = this.#mutableBoundaryGraphIds.has(graphId) || input.helperIds?.includes(graphId);
      if (!boundaryIsMutable) {
        for (const baseNode of baseGraph.nodes) {
          const identity = boundaryIdentity(baseNode);
          if (!identity) {
            continue;
          }
          const candidateIdentity = boundaryIdentity(candidateNodesById[baseNode.id]!);
          if (!candidateIdentity || !deepEqual(identity, candidateIdentity)) {
            diagnostics.push(
              diagnostic({
                key: `candidate:existing-boundary:${graphId}:${baseNode.id}`,
                ruleId: 'graph-boundary-identity',
                graphId,
                nodeId: baseNode.id,
                message:
                  'Existing Graph Input and Graph Output nodes cannot be deleted, retagged, or have their ID/data type changed by Graph Builder.',
              }),
            );
          }
        }
      }
      if (!boundaryIsMutable && !this.#additiveBoundaryGraphIds.has(graphId)) {
        for (const candidateNode of graph.nodes) {
          if (boundaryIdentity(candidateNode) && !boundaryIdentity(baseNodesById[candidateNode.id])) {
            diagnostics.push(
              diagnostic({
                key: `candidate:new-boundary:${graphId}:${candidateNode.id}`,
                ruleId: 'graph-boundary-identity',
                graphId,
                nodeId: candidateNode.id,
                message: 'Graph boundary nodes can only be created on the captured transient empty canvas.',
              }),
            );
          }
        }
      }

      const nodesById = candidateNodesById;
      const effectiveNodesById = getEffectiveNodesById(input.candidate, graph.nodes);
      if (Object.keys(nodesById).length !== graph.nodes.length) {
        diagnostics.push(
          diagnostic({
            key: `candidate:duplicate-node-id:${graphId}`,
            ruleId: 'node-id-uniqueness',
            graphId,
            message: 'Node IDs must be unique within the graph.',
          }),
        );
      }

      for (const node of graph.nodes) {
        const baseNode = baseNodesById[node.id];
        const directMutationRejection = this.#catalog.getDirectNodeMutationRejectionReason(baseNode, node);
        if (directMutationRejection) {
          diagnostics.push(
            diagnostic({
              key: `candidate:protected-node-mutation:${graphId}:${node.id}`,
              ruleId: 'protected-node-mutation',
              graphId,
              nodeId: node.id,
              message: directMutationRejection,
            }),
          );
        }
        const identityChanged = !baseNode || baseNode.type !== node.type;
        const configurationChanged = identityChanged || !deepEqual(baseNode.data, node.data);
        if (identityChanged && !this.#catalog.getNodeAuthoringChoiceId(node)) {
          diagnostics.push(
            diagnostic({
              key: `candidate:unsupported-node-type:${graphId}:${node.id}`,
              ruleId: 'captured-node-authoring',
              graphId,
              nodeId: node.id,
              message: `Node type "${node.type}" is unavailable from the captured project authoring catalog.`,
            }),
          );
        }
        if (!configurationChanged) continue;
        let effectiveType = node.type;
        try {
          effectiveType = getEffectiveNode(input.candidate, node).type;
        } catch {
          // Missing prefab sources are reported through the captured
          // authoring capability check below.
        }
        if (!this.#catalog.canResolveNodeType(effectiveType)) {
          diagnostics.push(
            diagnostic({
              key: `candidate:unsupported-node-settings:${graphId}:${node.id}`,
              ruleId: 'captured-node-authoring',
              graphId,
              nodeId: node.id,
              message: `Node "${node.title || node.id}" cannot be created or reconfigured because its type has no captured pure authoring adapter.`,
            }),
          );
        } else {
          try {
            this.resolveRichPorts({
              graphId,
              nodeId: node.id,
              project: input.candidate,
            });
          } catch {
            diagnostics.push(
              diagnostic({
                key: `candidate:unresolved-node-configuration:${graphId}:${node.id}`,
                ruleId: 'captured-node-authoring',
                graphId,
                nodeId: node.id,
                message: `Node "${node.title || node.id}" could not be resolved through its captured authoring adapter after the configuration change.`,
                verification: 'unverified',
              }),
            );
          }
        }

        // Node-wide configuration changes can leave individual rules intact.
        // Compare only the settings that determine each finding.
        const settingIssue = (fields: string[], issue: GraphDiagnostic) => {
          const same =
            input.allowExistingIssues &&
            !identityChanged &&
            (!baseNode.disabled || !!node.disabled) &&
            fields.every((field) =>
              deepEqual(
                (baseNode.data as Record<string, unknown>)?.[field],
                (node.data as Record<string, unknown>)?.[field],
              ),
            );
          diagnostics.push(
            same ? { ...issue, severity: 'warning', message: 'Pre-existing issue. ' + issue.message } : issue,
          );
        };
        if (node.type === 'llmChatV2') {
          const data = node.data as {
            autoContinueToolCalls?: unknown;
            maxToolRounds?: unknown;
            parallelToolCalls?: unknown;
            useToolCalling?: unknown;
          };
          if (
            data.useToolCalling !== true &&
            (data.autoContinueToolCalls === true || data.parallelToolCalls === true)
          ) {
            settingIssue(
              ['autoContinueToolCalls', 'parallelToolCalls', 'useToolCalling'],
              diagnostic({
                key: `tool-config:disabled:${graphId}:${node.id}`,
                ruleId: 'tool-delegate-mismatch',
                graphId,
                nodeId: node.id,
                message:
                  'LLM Chat must enable tool calling before automatic continuation or parallel tool calls can be enabled.',
              }),
            );
          }
          if (
            data.autoContinueToolCalls === true &&
            (typeof data.maxToolRounds !== 'number' ||
              !Number.isSafeInteger(data.maxToolRounds) ||
              data.maxToolRounds < 1)
          ) {
            settingIssue(
              ['autoContinueToolCalls', 'maxToolRounds'],
              diagnostic({
                key: `tool-config:round-limit:${graphId}:${node.id}`,
                ruleId: 'tool-delegate-mismatch',
                graphId,
                nodeId: node.id,
                message: 'Auto-continuing LLM Chat requires maxToolRounds to be a positive safe integer.',
              }),
            );
          }
        }

        if (node.type === 'loopUntil') {
          const data = node.data as {
            conditionType?: unknown;
            inputToCheck?: unknown;
            maxIterations?: unknown;
            targetGraph?: unknown;
          };
          if (
            typeof data.targetGraph !== 'string' ||
            !Object.hasOwn(input.candidate.graphs, data.targetGraph as GraphId)
          ) {
            settingIssue(
              ['targetGraph'],
              diagnostic({
                key: `loop-config:target:${graphId}:${node.id}`,
                ruleId: 'loop-target-graph',
                graphId,
                nodeId: node.id,
                message: 'Graph Builder-authored Loop Until nodes require an existing target graph.',
              }),
            );
          } else if (data.targetGraph === graphId) {
            settingIssue(
              ['targetGraph'],
              diagnostic({
                key: `loop-config:self-target:${graphId}:${node.id}`,
                ruleId: 'loop-target-graph',
                graphId,
                nodeId: node.id,
                message:
                  'Loop Until cannot target the graph that contains it because that would recurse before its iteration limit can apply.',
              }),
            );
          }
          if (
            typeof data.maxIterations !== 'number' ||
            !Number.isSafeInteger(data.maxIterations) ||
            data.maxIterations < 1
          ) {
            settingIssue(
              ['maxIterations'],
              diagnostic({
                key: `loop-config:iteration-limit:${graphId}:${node.id}`,
                ruleId: 'loop-iteration-limit',
                graphId,
                nodeId: node.id,
                message: 'Graph Builder-authored Loop Until nodes require a positive safe-integer maxIterations.',
              }),
            );
          }
          if (
            data.conditionType === 'inputEqual' &&
            (typeof data.inputToCheck !== 'string' || data.inputToCheck.trim().length === 0)
          ) {
            settingIssue(
              ['conditionType', 'inputToCheck'],
              diagnostic({
                key: `loop-config:input-equal:${graphId}:${node.id}`,
                ruleId: 'loop-stop-condition',
                graphId,
                nodeId: node.id,
                message: 'Loop Until inputEqual requires a non-empty inputToCheck output name.',
              }),
            );
          }
        }
      }

      const seenConnections = new Set<string>();
      const baseline = input.allowExistingIssues
        ? new Set(baseGraph.connections.map(graphBuilderConnectionKey))
        : undefined;
      const occupiedInputs = new Set<string>();
      graph.connections.forEach((connection, index) => {
        const wireKey = graphBuilderConnectionKey(connection);
        if (seenConnections.has(wireKey)) {
          diagnostics.push(
            diagnostic({
              key: `candidate:duplicate-connection:${graphId}:${index}`,
              ruleId: 'connection-uniqueness',
              graphId,
              message: 'Duplicate connection endpoint tuples are not allowed.',
            }),
          );
        }
        seenConnections.add(wireKey);

        const inputKey = graphBuilderStringTupleKey(connection.inputNodeId, connection.inputId);
        if (occupiedInputs.has(inputKey)) {
          diagnostics.push(
            diagnostic({
              key: `candidate:occupied-input:${graphId}:${index}`,
              ruleId: 'single-input-occupancy',
              graphId,
              nodeId: connection.inputNodeId,
              portId: connection.inputId,
              message: 'An input port cannot have more than one incoming connection.',
            }),
          );
        }
        occupiedInputs.add(inputKey);

        const connectionValidation = this.#validateConnectionWithoutTopology(graphId, connection, input.candidate);
        const unchanged =
          connectionValidation.cause !== undefined &&
          baseline?.has(wireKey) &&
          (input.base === input.candidate ||
            deepEqual(
              this.#validateConnectionWithoutTopology(graphId, connection, input.base).cause,
              connectionValidation.cause,
            ));
        for (const finding of connectionValidation.diagnostics) {
          diagnostics.push(
            unchanged
              ? {
                  ...finding,
                  severity: 'warning',
                  message: `Pre-existing connection issue. ${finding.message}`.slice(
                    0,
                    GRAPH_BUILDER_LIMITS.maxDiagnosticMessageLength,
                  ),
                }
              : finding,
          );
        }
      });

      for (const node of graph.nodes) {
        if (
          node.type !== 'llmChatV2' ||
          node.disabled ||
          node.isSplitRun ||
          (node.data as { useToolCalling?: unknown }).useToolCalling !== true ||
          (node.data as { autoContinueToolCalls?: unknown }).autoContinueToolCalls !== true
        ) {
          continue;
        }

        const delegates = graph.connections.filter((connection) => {
          if (
            connection.outputNodeId !== node.id ||
            connection.outputId !== 'function-calls' ||
            connection.inputId !== 'function-call'
          ) {
            return false;
          }
          const delegate = nodesById[connection.inputNodeId];
          return delegate?.type === 'delegateFunctionCall' && !delegate.disabled;
        });
        if (delegates.length > 1) {
          diagnostics.push(
            diagnostic({
              key: `tool-config:ambiguous-delegate:${graphId}:${node.id}`,
              ruleId: 'tool-delegate-mismatch',
              graphId,
              nodeId: node.id,
              message:
                'An auto-continuing LLM Chat may have at most one active Tool Calls connection to Delegate Tool Call.',
            }),
          );
        }
      }

      const topologyViolation = getAsyncBranchTopologyViolation({
        connections: graph.connections,
        graphId,
        nodesById: effectiveNodesById,
        project: input.candidate,
      });
      if (topologyViolation) {
        diagnostics.push(
          diagnostic({
            key: `candidate:async:${graphId}:${topologyViolation.kind}:${topologyViolation.nodeId}`,
            ruleId: `async-branch-${topologyViolation.kind}`,
            graphId,
            nodeId: topologyViolation.nodeId,
            message: topologyViolation.message,
          }),
        );
      }

      // Data Buses are not ordinary runtime nodes: their authored channels
      // become direct execution edges only after topology compilation. Raw
      // port validation above cannot see relay cycles or effective-provider
      // conflicts, so validate the same compiled topology that execution uses
      // before the draft is accepted.
      try {
        compileDataBusTopology({
          connections: graph.connections,
          graphNodes: graph.nodes.map((node) => effectiveNodesById[node.id] ?? node),
        });
      } catch (error) {
        diagnostics.push(
          diagnostic({
            key: `candidate:data-bus-topology:${graphId}`,
            ruleId: 'data-bus-topology',
            graphId,
            message:
              error instanceof Error
                ? `Data Bus topology cannot be compiled: ${error.message}`
                : 'Data Bus topology cannot be compiled.',
          }),
        );
      }

      const boundaryIds = new Map<string, NodeId>();
      for (const node of graph.nodes) {
        if (node.type !== 'graphInput' && node.type !== 'graphOutput') {
          continue;
        }
        const boundaryId = (node.data as { id?: unknown } | undefined)?.id;
        if (typeof boundaryId !== 'string' || boundaryId.length === 0) {
          diagnostics.push(
            diagnostic({
              key: `candidate:boundary-id:${graphId}:${node.id}`,
              ruleId: 'graph-boundary-id',
              graphId,
              nodeId: node.id,
              message: 'Graph Input and Graph Output nodes require a non-empty boundary ID.',
            }),
          );
          continue;
        }
        const key = graphBuilderStringTupleKey(node.type, boundaryId);
        const previous = boundaryIds.get(key);
        if (previous) {
          diagnostics.push(
            diagnostic({
              key: `candidate:duplicate-boundary:${graphId}:${node.type}:${boundaryId}`,
              ruleId: 'graph-boundary-id-uniqueness',
              graphId,
              nodeId: node.id,
              message: `${node.type === 'graphInput' ? 'Graph Input' : 'Graph Output'} ID "${boundaryId}" is duplicated.`,
            }),
          );
        } else {
          boundaryIds.set(key, node.id);
        }
      }
    }

    return validation(diagnostics);
  }

  /** Only final drafts need to be runnable. Intermediate documents can be partially wired. */
  validateForPreview(
    input: Parameters<AppGraphBuilderAuthoringSemantics['validateCandidate']>[0] & {
      activeGraphId: GraphId;
      selectedNodeIds?: readonly NodeId[];
      canReadGraph?: (id: GraphId) => boolean;
      isFrozen?: (graphId: GraphId, nodeId: NodeId) => boolean;
    },
  ): GraphValidationResult {
    const structural = this.validateCandidate({ ...input, allowExistingIssues: true });
    if (structural.completeness !== 'complete' || structural.blockingDiagnosticKeys.length) return structural;
    const diagnostics = [...structural.diagnostics];
    const helpers = new Set(input.helperIds);
    // Empty shells provide content baselines only. In particular their names
    // must not appear in the original tool routing table.
    const original = helpers.size
      ? {
          ...input.base,
          graphs: Object.fromEntries(Object.entries(input.base.graphs).filter(([id]) => !helpers.has(id as GraphId))),
        }
      : input.base;
    const before = discoverGraphCalls(original);
    const after = discoverGraphCalls(input.candidate);
    for (const issue of checkHelperGraphs(after, input.activeGraphId, input.helperIds ?? [])) {
      diagnostics.push(diagnostic({ ...issue, key: issue.ruleId + ':' + issue.graphId }));
    }
    for (const { graphId, message, blocking } of checkNewCallCycles(
      before,
      after,
      input.changedGraphIds,
      input.helperIds ?? [],
    )) {
      diagnostics.push({
        ...diagnostic({ key: 'recursive-call:' + graphId + ':' + message, ruleId: 'recursive-call', graphId, message }),
        severity: blocking ? 'error' : 'warning',
      });
    }
    const callers = reviewCallers(
      before,
      after,
      input.changedGraphIds,
      input.canReadGraph ?? ((id) => input.changedGraphIds.includes(id)),
      ({ graphId, node, target }) => {
        if (!target || (node.type !== 'subGraph' && node.type !== 'loopUntil')) return;
        const originalPorts = before.boundary(target);
        const nextPorts = after.boundary(target);
        for (const wire of after.index(graphId).graph.connections) {
          const inputSide = wire.inputNodeId === node.id;
          if (!inputSide && wire.outputNodeId !== node.id) continue;
          const portId = inputSide ? wire.inputId : wire.outputId;
          const side = inputSide ? 'inputs' : 'outputs';
          const old = originalPorts[side].find((port) => port.portId === portId);
          const next = nextPorts[side].find((port) => port.portId === portId);
          if (old?.dataType === next?.dataType) continue;
          const check = this.#validateConnectionWithoutTopology(graphId, wire, input.candidate);
          if (check.completeness !== 'complete') return 'incomplete';
          if (check.blockingDiagnosticKeys.length) return 'broken';
        }
      },
    );
    for (const issue of callers) {
      diagnostics.push({
        ...diagnostic({
          ...issue,
          verification:
            issue.severity === 'warning' || issue.ruleId === 'unverified-caller' ? 'unverified' : 'verified',
        }),
        severity: issue.severity,
      });
    }
    for (const id of new Set(input.changedGraphIds)) {
      const graphId = id as GraphId;
      diagnostics.push(
        ...verifyDraftGraph(input.base, input.candidate, {
          graphId,
          catalog: this.#catalog,
          effectiveNodes: getEffectiveNodesById,
          inputs: (node, incident, nodes, project) => this.#portDefinitions(node, incident, nodes, project).inputs,
        }),
      );
      diagnostics.push(
        ...reviewGraphDesign(
          graphId,
          input.base.graphs[graphId]!,
          input.candidate.graphs[graphId]!,
          (nodeId) => this.resolveRichPorts({ graphId, nodeId, project: input.base }),
          (nodeId) => this.resolveRichPorts({ graphId, nodeId, project: input.candidate }),
        ),
      );
    }
    if (diagnostics.some((issue) => issue.severity === 'error')) return validation(diagnostics);
    diagnostics.push(
      ...reviewImpact(before, after, {
        ...input,
        effectiveNode: (snapshot, node) => {
          try {
            return getEffectiveNode(snapshot.project, node);
          } catch {
            return node;
          }
        },
        isPlugin: (type) => !this.#catalog.canResolveNodeType(type) || !!this.#registry.getPluginFor(type),
      }),
    );
    return validation(diagnostics);
  }

  resolveRichPorts(input: {
    graphId: GraphId;
    nodeId: NodeId;
    project: GraphBuilderAuthoringProject;
  }): RichResolvedNodePorts {
    const graph = input.project.graphs[input.graphId];
    if (!graph) {
      throw new Error(`Graph "${input.graphId}" does not exist.`);
    }
    const storedNode = graph.nodes.find((node) => node.id === input.nodeId);
    if (!storedNode) {
      throw new Error(`Node "${input.nodeId}" does not exist in graph "${input.graphId}".`);
    }

    const effectiveNode = getEffectiveNode(input.project, storedNode);
    if (!this.#catalog.canResolveNodeType(effectiveNode.type)) {
      throw new Error(`Node type "${effectiveNode.type}" has no captured pure port adapter.`);
    }

    const nodesById = getEffectiveNodesById(input.project, graph.nodes);
    nodesById[input.nodeId] = effectiveNode;
    const incidentConnections = graph.connections.filter(
      (connection) => connection.inputNodeId === input.nodeId || connection.outputNodeId === input.nodeId,
    );
    return this.#portDefinitions(effectiveNode, incidentConnections, nodesById, input.project);
  }

  #portDefinitions(
    effectiveNode: ChartNode,
    incidentConnections: NodeConnection[],
    nodesById: Record<NodeId, ChartNode>,
    project: GraphBuilderAuthoringProject,
  ): RichResolvedNodePorts {
    const instance = this.#registry.createDynamicImpl(effectiveNode);
    return {
      inputs: instance.getInputDefinitionsIncludingBuiltIn(
        incidentConnections,
        nodesById,
        project as Project,
        this.#referencedProjects,
      ),
      outputs: instance.getOutputDefinitions(
        incidentConnections,
        nodesById,
        project as Project,
        this.#referencedProjects,
      ),
    };
  }

  #validateConnectionWithoutTopology(
    graphId: GraphId,
    connection: NodeConnection,
    project: GraphBuilderAuthoringProject,
  ): GraphValidationResult & { cause?: unknown } {
    const graph = project.graphs[graphId];
    if (!graph) {
      return validation([
        diagnostic({
          key: `connection:missing-graph:${graphId}`,
          ruleId: 'graph-existence',
          graphId,
          message: 'The graph containing this connection does not exist.',
        }),
      ]);
    }

    const nodesById = toNodesById(graph.nodes);
    const outputNode = nodesById[connection.outputNodeId];
    const inputNode = nodesById[connection.inputNodeId];
    const endpoints = graphBuilderStringTupleKey(graphId, graphBuilderConnectionKey(connection));
    if (!outputNode || !inputNode) {
      return validation([
        diagnostic({
          key: `connection:missing-node:${endpoints}`,
          ruleId: 'connection-node-existence',
          graphId,
          message: 'Both connection endpoints must reference existing nodes.',
        }),
      ]);
    }

    let outputPorts: RichResolvedNodePorts;
    let inputPorts: RichResolvedNodePorts;
    try {
      outputPorts = this.resolveRichPorts({ graphId, nodeId: outputNode.id, project });
      inputPorts = this.resolveRichPorts({ graphId, nodeId: inputNode.id, project });
    } catch {
      return validation([
        diagnostic({
          key: `connection:unresolved-ports:${endpoints}`,
          ruleId: 'captured-port-resolution',
          graphId,
          message: 'A connection endpoint could not be resolved through its captured pure port adapter.',
          verification: 'unverified',
        }),
      ]);
    }

    const outputPort = outputPorts.outputs.find((port) => port.id === connection.outputId);
    const inputPort = inputPorts.inputs.find((port) => port.id === connection.inputId);
    // Only a fully resolved wire with the same effective contract may inherit
    // a defect. A missing port is distinct from a failed adapter lookup.
    const issue = (finding: GraphDiagnostic) => ({
      ...validation([finding]),
      cause: {
        rule: finding.ruleId,
        endpoints: [outputNode, inputNode].map((stored) => {
          const effective = getEffectiveNode(project, stored);
          return [stored.type, effective.type, !!effective.disabled];
        }),
        output: outputPort && [outputPort.dataType],
        input: inputPort && [inputPort.dataType, !!inputPort.coerced, !!inputPort.required],
      },
    });
    if (!outputPort || !inputPort) {
      const portId = outputPort ? connection.inputId : connection.outputId;
      return issue(
        diagnostic({
          key: `connection:missing-port:${endpoints}`,
          ruleId: 'connection-port-existence',
          graphId,
          nodeId: outputPort ? inputNode.id : outputNode.id,
          portId,
          message:
            (outputPort ? 'Input ' : 'Output ') +
            JSON.stringify(toBoundedGraphBuilderIdentifier(portId)) +
            ' no longer exists. Reconnect the wire to a current port or restore the missing port.',
        }),
      );
    }

    const compatibility = getPortCompatibilityStatus({
      draggingDataType: outputPort.dataType,
      portDataType: inputPort.dataType,
      canCoerce: inputPort.coerced === true,
      isInput: true,
    });
    if (compatibility === 'compatible' || compatibility === 'coerced') {
      return validation([]);
    }
    return issue(
      diagnostic({
        key: `connection:type:${endpoints}`,
        ruleId: 'connection-data-type',
        graphId,
        nodeId: inputNode.id,
        portId: inputPort.id,
        message: `Output type ${JSON.stringify(outputPort.dataType)} is incompatible with input type ${JSON.stringify(inputPort.dataType)}.`,
      }),
    );
  }
}

export function createAppGraphBuilderAuthoringSemantics(
  options: CreateGraphBuilderAuthoringSemanticsOptions,
): AppGraphBuilderAuthoringSemantics {
  return new AppGraphBuilderAuthoringSemantics(options);
}
