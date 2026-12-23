import type {
  ChartNode,
  GraphId,
  NodeConnection,
  NodeId,
  NodeInputDefinition,
  NodeOutputDefinition,
} from '@valerypopoff/rivet2-core';
import {
  GRAPH_BUILDER_DANGEROUS_KEYS,
  GRAPH_BUILDER_LIMITS,
  parsePortableJson,
  type GraphBuilderAuthoringProject,
  type GraphBuilderReadRequest,
  type PortableJsonObject,
} from '../../domain/graphBuilder/index.js';
import type { AppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import { discoverGraphCalls } from './helperGraphs.js';
import { getVirtualGraphDocumentPath, type VirtualGraphWorkspace } from './virtualGraphWorkspace.js';

const MAX_NODES = 24;
const MAX_CONNECTIONS = 64;
const MAX_TRACE_STEPS = 64;
const MAX_PORTS = 32;
const MAX_BYTES = 32 * 1024;

const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

export function truncateReadText(value: string, maximum: number): string {
  if (value.length <= maximum) {
    return value;
  }
  let prefixLength = Math.max(0, maximum - 1);
  const finalCodeUnit = value.charCodeAt(prefixLength - 1);
  const nextCodeUnit = value.charCodeAt(prefixLength);
  if (finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff && nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
    prefixLength -= 1;
  }
  return `${value.slice(0, prefixLength)}…`;
}

export function describePorts(
  ports: ReturnType<AppGraphBuilderAuthoringSemantics['resolveRichPorts']>,
  limit?: number,
) {
  const describe = (port: NodeInputDefinition | NodeOutputDefinition) => ({
    id: port.id,
    dataType: typeof port.dataType === 'string' ? port.dataType : [...port.dataType],
    ...(port.title && port.title !== port.id && { title: truncateReadText(port.title, 256) }),
    ...('required' in port && port.required && { required: true }),
    ...('coerced' in port && port.coerced !== undefined && { coerced: port.coerced }),
  });
  return { inputs: ports.inputs.slice(0, limit).map(describe), outputs: ports.outputs.slice(0, limit).map(describe) };
}

// Lazily materialize YAML only for readable graphs with a returned node.
export function nodeLocations(workspace: VirtualGraphWorkspace) {
  const lines = new Map<GraphId, Map<NodeId, number>>();
  return (graphId: GraphId, nodeId: NodeId) => {
    let graph = lines.get(graphId);
    if (!graph) {
      graph = new Map(workspace.nodeResources(graphId).map((node) => [node.id, node.startLine]));
      lines.set(graphId, graph);
    }
    return { path: getVirtualGraphDocumentPath(graphId), startLine: graph.get(nodeId) ?? 1 };
  };
}

// Data has already passed the workspace's secret filter. Leave a path to
// exact YAML when a large or nonportable setting would crowd out its peers.
function describeSettings(data: unknown) {
  const settings: PortableJsonObject = Object.create(null);
  let truncated = false;
  let remaining = 4096;
  const entries = Object.entries(data ?? {});
  for (const [key, value] of entries.slice(0, 64)) {
    if (value === undefined) continue;
    if (GRAPH_BUILDER_DANGEROUS_KEYS.has(key) || key.length > GRAPH_BUILDER_LIMITS.maxIdentifierLength) {
      truncated = true;
      continue;
    }
    try {
      const long = typeof value === 'string' && value.length > 1024;
      const setting = parsePortableJson(long ? truncateReadText(value, 1024) : value, {
        maxArrayItems: 32,
        maxObjectEntries: 32,
        maxStringLength: 1024,
        maxDepth: 6,
        maxBytes: remaining,
      });
      const cost = bytes([key, setting]);
      if (long || cost > remaining) truncated = true;
      if (cost > remaining) continue;
      settings[key] = setting;
      remaining -= cost;
    } catch {
      truncated = true;
    }
  }
  return { settings, ...((truncated || entries.length > 64) && { settingsTruncated: true }) };
}

type Step = { graphId: GraphId; id: NodeId; upstream: number; downstream: number; port?: string; returning?: boolean };

export function inspectNodes(
  workspace: VirtualGraphWorkspace,
  semantics: AppGraphBuilderAuthoringSemantics,
  project: GraphBuilderAuthoringProject,
  graphId: GraphId,
  request: Extract<GraphBuilderReadRequest, { type: 'inspect-nodes' }>,
): PortableJsonObject {
  const calls = discoverGraphCalls(project);
  const portsByGraph = new Map<GraphId, ReturnType<AppGraphBuilderAuthoringSemantics['graphPorts']>>();
  const readable = (id: GraphId) => workspace.access(id) !== 'interface-only';
  const location = nodeLocations(workspace);
  const nodes: PortableJsonObject[] = [];
  const connections: PortableJsonObject[] = [];
  const seenWires = new Set<NodeConnection>();
  const queue = new Map<string, Step>();
  const projected = new Set<string>();
  const namedPorts = (node: ChartNode) => node.type === 'subGraph' || node.type === 'loopUntil';
  let truncated = false;
  let remaining = MAX_BYTES - 128;

  function enqueue(step: Step) {
    if (!readable(step.graphId)) return;
    // Follow each direction and port separately, but project a node only
    // once. Two input wires must not turn into a trace of every input.
    const key = JSON.stringify([
      step.graphId,
      step.id,
      step.upstream > 0,
      step.downstream > 0,
      step.port,
      step.returning,
    ]);
    if (queue.has(key)) return;
    if (queue.size < MAX_TRACE_STEPS) queue.set(key, step);
    else truncated = true;
  }

  function append(list: PortableJsonObject[], value: PortableJsonObject) {
    const cost = bytes(value) + 1;
    if (cost > remaining) {
      truncated = true;
      return false;
    }
    remaining -= cost;
    list.push(value);
    return true;
  }

  function describe(node: ChartNode, step: Step): PortableJsonObject {
    const { graphId, id } = step;
    const fields: PortableJsonObject = {
      graphId,
      id,
      type: node.type,
      title: truncateReadText(node.title, 128),
      ...location(graphId, id),
      ...(node.disabled && { disabled: true }),
      ...(node.isConditional && { isConditional: true }),
      ...(node.isSplitRun && { isSplitRun: true }),
      ...describeSettings(node.data),
    };
    if (fields.settingsTruncated) truncated = true;
    try {
      let graph = portsByGraph.get(graphId);
      if (!graph) {
        graph = semantics.graphPorts(project, graphId);
        portsByGraph.set(graphId, graph);
      }
      const ports = graph.resolve(id);
      fields.ports = describePorts(ports, MAX_PORTS);
      if (ports.inputs.length > MAX_PORTS || ports.outputs.length > MAX_PORTS) {
        fields.portsTruncated = true;
        truncated = true;
      }
    } catch {
      fields.portResolutionStatus = 'unavailable';
    }
    return fields;
  }

  // Breadth first, with the requested nodes ahead of their neighbours.
  for (const id of request.nodeIds)
    enqueue({
      graphId,
      id: id as NodeId,
      upstream: request.upstream ?? 0,
      downstream: request.downstream ?? 0,
    });
  for (const step of queue.values()) {
    const { id, graphId, upstream, downstream } = step;
    const index = calls.index(graphId);
    const node = index.nodesById.get(id);
    const key = JSON.stringify([graphId, id]);
    if (!projected.has(key) && nodes.length >= MAX_NODES) {
      truncated = true;
      break;
    }
    if (!node) {
      if (!projected.has(key)) append(nodes, { graphId, id, status: 'missing' });
      projected.add(key);
      continue;
    }
    const sites = calls.calls(graphId).filter((call) => call.node.id === id);
    if (!projected.has(key)) {
      projected.add(key);
      const fields = describe(node, step);
      if (sites.length) {
        fields.calls = sites.slice(0, MAX_PORTS).map(({ target, kind, state }) => ({
          kind,
          state,
          ...(target && { target, access: workspace.access(target) }),
        }));
        if (sites.length > MAX_PORTS) truncated = true;
      }
      if (!append(nodes, fields)) break;
    }

    // On the way out of a helper, only the matching caller port continues
    // this branch. Traversing the call again would expose unrelated inputs.
    const follows = (port: string) => !step.returning || !step.port || step.port === port;
    for (const wire of index.graph.connections) {
      const { inputNodeId, inputId, outputNodeId, outputId } = wire;
      if (inputNodeId !== id && outputNodeId !== id) continue;
      if (!seenWires.has(wire)) {
        if (
          connections.length >= MAX_CONNECTIONS ||
          !append(connections, { graphId, inputNodeId, inputId, outputNodeId, outputId })
        ) {
          truncated = true;
          break;
        }
        seenWires.add(wire);
      }
      if (inputNodeId === id && upstream && follows(inputId))
        enqueue({ graphId, id: outputNodeId, upstream: upstream - 1, downstream: 0, port: outputId });
      if (outputNodeId === id && downstream && follows(outputId))
        enqueue({ graphId, id: inputNodeId, upstream: 0, downstream: downstream - 1, port: inputId });
    }
    if (step.returning || (!upstream && !downstream)) continue;
    for (const call of sites.slice(0, MAX_PORTS)) {
      if (call.state !== 'active' || !call.target || !readable(call.target)) continue;
      const boundary = calls.boundary(call.target);
      const named = namedPorts(node);
      if (downstream)
        for (const input of boundary.inputs) {
          if (input.nodeId && (!named || !step.port || step.port === input.portId))
            enqueue({ graphId: call.target, id: input.nodeId, upstream: 0, downstream: downstream - 1 });
        }
      if (upstream)
        for (const output of boundary.outputs) {
          if (
            (!named || !step.port || step.port === output.portId) &&
            (!call.requestedOutputs || call.requestedOutputs.has(output.id))
          )
            enqueue({ graphId: call.target, id: output.nodeId, upstream: upstream - 1, downstream: 0 });
        }
    }
    const output = node.type === 'graphOutput';
    if (!(output && downstream) && !(node.type === 'graphInput' && upstream)) continue;
    const port = (node.data as { id: string }).id;
    for (const caller of calls.ids) {
      if (!readable(caller)) continue;
      for (const call of calls.active(caller)) {
        if (call.target !== graphId || (output && call.requestedOutputs && !call.requestedOutputs.has(port))) continue;
        enqueue({
          graphId: caller,
          id: call.node.id,
          returning: true,
          port: namedPorts(call.node) ? port : undefined,
          upstream: output ? 0 : upstream - 1,
          downstream: output ? downstream - 1 : 0,
        });
      }
    }
  }
  return { nodes, connections, truncated };
}
