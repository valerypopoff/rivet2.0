import {
  isDataTypeAccepted,
  type ChartNode,
  type DataValue,
  type GraphId,
  type NodeId,
  type PortId,
} from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import { graphBuilderStringTupleKey } from '../../domain/graphBuilder/index.js';
import type { GraphDependencyIndex } from '../../utils/graphDependencyDiscovery.js';
import { behavior } from './impactReview.js';
import { requestedNodes, type GraphCall, type ProjectCalls } from './helperGraphs.js';

export type CallerFinding = {
  key: string;
  ruleId: string;
  graphId: GraphId;
  nodeId?: NodeId;
  portId?: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
};

// Walk the union of both snapshots. Keep individual sites for binding checks,
// but never follow dynamic targets as though they were proven calls.
function affectedGraphs(before: ProjectCalls, after: ProjectCalls, edited: Set<GraphId>) {
  const parents = new Map<GraphId, Set<GraphId>>();
  for (const snapshot of [before, after]) {
    for (const id of snapshot.ids) {
      for (const { target } of snapshot.active(id)) {
        if (!parents.has(target)) parents.set(target, new Set());
        parents.get(target)!.add(id);
      }
    }
  }
  const affected = new Set(edited);
  for (const id of affected) {
    for (const caller of parents.get(id) ?? []) affected.add(caller);
  }
  return affected;
}

function supplier(index: GraphDependencyIndex, nodeId: NodeId, portId: string) {
  const wire = index.firstValidInputConnections.get(nodeId)?.get(portId as PortId);
  if (!wire) return;
  const node = index.nodesById.get(wire.outputNodeId);
  if (!node || node.disabled) return;
  return { id: node.id, type: node.type, port: wire.outputId, conditional: !!node.isConditional, data: node.data };
}

type Binding = {
  kind: 'wired' | 'configured' | 'dynamic' | 'default' | 'implicit' | 'runtime';
  value?: unknown;
  conditional?: boolean;
};
type Contract = {
  bindings: Map<string, Binding>;
  failures: Map<string, { message: string; cause: unknown; portId?: string }>;
  outputs: string[];
};

// Evidence is local to comparison. Never send caller data or source text to the model.
function contract(snapshot: ProjectCalls, call: GraphCall): Contract {
  const { node, graphId, target } = call;
  const { type } = node;
  const caller = snapshot.index(graphId);
  const data = node.data as {
    inputData?: Record<string, DataValue>;
    graphId?: string;
    targetGraph?: string;
    useErrorOutput?: boolean;
    inputToCheck?: string;
    conditionType?: string;
    targetValue?: string;
  };
  const bindings: Contract['bindings'] = new Map();
  const failures: Contract['failures'] = new Map();
  const result: Contract = { bindings, failures, outputs: [] };
  if (!target) {
    if (call.kind === 'invalid')
      failures.set('missing-call-target', {
        message: 'Choose an existing local target for this call.',
        cause:
          type === 'callGraph'
            ? supplier(caller, node.id, 'graph')
            : type === 'subGraph'
              ? data.graphId
              : type === 'loopUntil'
                ? data.targetGraph
                : node.data,
      });
    return result;
  }
  const callee = snapshot.index(target);
  const boundary = snapshot.boundary(target);
  const named = type === 'subGraph' || type === 'loopUntil';
  const outputs = boundary.outputs
    .filter((o) => !callee.nodesById.get(o.nodeId)?.disabled && supplier(callee, o.nodeId, 'value'))
    .map((o) => o.id);
  const consumes = caller.connectionsByOutputNodeId.get(node.id) ?? [];
  result.outputs = outputs;
  if (named) {
    // A single composition may define the input after the call. Check the
    // completed interface here, alongside the other caller invariants.
    if (data.inputData) {
      const ports = new Map(boundary.inputs.map((input) => [input.portId, input.dataType]));
      for (const [portId, value] of Object.entries(data.inputData)) {
        const expected = ports.get(portId as PortId);
        if (expected && typeof value?.type === 'string' && isDataTypeAccepted(value.type, expected)) continue;
        failures.set('invalid-call-argument:' + portId, {
          message: 'Configure inputData using an existing helper input port ID and its declared type.',
          cause: [expected, value],
          portId,
        });
      }
    }
    const unavailable = boundary.outputs
      .filter(
        (o) =>
          !outputs.includes(o.id) &&
          consumes.some((w) => w.outputId === o.portId && !caller.nodesById.get(w.inputNodeId)?.disabled),
      )
      .map((o) => o.id);
    if (unavailable.length)
      failures.set('missing-call-output', {
        message: 'The caller uses a helper output with no enabled source. Connect the Graph Output or update the call.',
        cause: unavailable,
      });
    const collisions = boundary.outputs
      .filter((o) =>
        type === 'loopUntil' ? ['iteration', 'completed'].includes(o.id) : data.useErrorOutput && o.id === 'error',
      )
      .map((o) => o.id);
    if (node.isConditional && boundary.inputs.some((i) => i.id === '$if')) collisions.push('$if');
    if (collisions.length)
      failures.set('call-port-collision', {
        message: 'A helper port conflicts with a built-in port on its caller. Choose another ID for the added port.',
        cause: collisions,
      });
  }
  if (
    type === 'loopUntil' &&
    data.conditionType === 'inputEqual' &&
    (!data.inputToCheck || !outputs.includes(data.inputToCheck) || !data.targetValue)
  ) {
    failures.set('loop-stop-condition', {
      message: 'Loop Until needs an enabled target output and a nonempty comparison value.',
      cause: [data.inputToCheck, data.targetValue],
    });
  }
  if (type === 'delegateFunctionCall' && !outputs.includes('output')) {
    failures.set('tool-handler-output', {
      message: 'A delegated tool handler needs an enabled Graph Output named "output" that can return a string.',
      cause: target,
    });
  }

  const used = call.requestedOutputs && requestedNodes(callee, call.requestedOutputs);
  for (const { id, nodeId, portId } of boundary.inputs) {
    if (!nodeId || (used && !used.has(nodeId))) continue;
    const input = callee.nodesById.get(nodeId)!;
    const { useDefaultValueInput, defaultValue } = input.data as {
      useDefaultValueInput?: boolean;
      defaultValue?: unknown;
    };
    const wire = named && supplier(caller, node.id, portId);
    const toolArgument =
      type === 'delegateFunctionCall' && ['_function_name', '_arguments', '_rivet_tool_call'].includes(id);
    const configured =
      named && data.inputData && Object.hasOwn(data.inputData, portId) ? data.inputData[portId] : undefined;
    const dynamic = useDefaultValueInput && supplier(callee, nodeId, 'default');
    if (input.disabled) {
      if (wire || configured != null || toolArgument)
        failures.set('disabled-call-input:' + id, {
          message: 'An argument is supplied to a disabled Graph Input. Restore the input or remove the binding.',
          portId: id,
          cause: wire || configured,
        });
      continue;
    }
    // Call Graph passes a single object. Delegated tools supply arguments at
    // runtime. Neither exposes one input wire per target field.
    if (toolArgument) bindings.set(id, { kind: 'wired' });
    else if (!named && (type !== 'callGraph' || supplier(caller, node.id, 'inputs')))
      bindings.set(id, { kind: 'runtime' });
    else if (wire)
      bindings.set(id, { kind: 'wired', value: [wire.id, wire.port, wire.type], conditional: wire.conditional });
    else if (configured != null) bindings.set(id, { kind: 'configured', value: configured });
    else if (dynamic) bindings.set(id, { kind: 'dynamic', value: dynamic, conditional: dynamic.conditional });
    else if (defaultValue != null) bindings.set(id, { kind: 'default', value: defaultValue });
    else bindings.set(id, { kind: 'implicit' });
  }
  return result;
}

function bindingRisk(was: Binding | undefined, now: Binding) {
  if (deepEqual(was, now)) return;
  if (was?.kind === 'configured' && now.kind !== 'configured')
    return ['lost-call-override', 'A configured argument is no longer used. Check the replacement value.'] as const;
  if (now.kind === 'implicit')
    return ['unwired-helper-input', 'An argument is now unsupplied and may use the implicit type default.'] as const;
  if (now.conditional)
    return [
      'conditional-call-input',
      'This argument depends on a conditional source. Check the excluded branch.',
    ] as const;
  if (now.kind === 'default' || now.kind === 'dynamic')
    return ['changed-call-default', 'A call may now use a new or changed Graph Input default.'] as const;
  if (now.kind === 'runtime')
    return ['runtime-call-input', 'Check argument names and values supplied at runtime for this call.'] as const;
  if (was?.kind === 'wired' && now.kind === 'configured')
    return ['changed-call-default', 'An argument lost its wire and now uses the configured value.'] as const;
}

function siteKey({ node, kind, target }: GraphCall) {
  return graphBuilderStringTupleKey(node.id, node.type, kind, target ?? '');
}

export function reviewCallers(
  before: ProjectCalls,
  after: ProjectCalls,
  changed: readonly GraphId[],
  canRead: (id: GraphId) => boolean,
  recheck: (call: GraphCall) => 'broken' | 'incomplete' | undefined,
): CallerFinding[] {
  const edited = new Set(
    changed.filter(
      (id) =>
        !before.project.graphs[id] ||
        !deepEqual(behavior(before.project.graphs[id]!), behavior(after.project.graphs[id]!)),
    ),
  );
  if (!edited.size) return [];
  const affected = affectedGraphs(before, after, edited);
  const findings = new Map<string, CallerFinding>();
  for (const id of after.ids) {
    const previous = before.project.graphs[id] ? before.calls(id) : [];
    const current = after.calls(id);
    if (!previous.length && !current.length) continue;
    const readable = canRead(id);
    function report(
      call: GraphCall,
      ruleId: string,
      message: string,
      severity: CallerFinding['severity'] = 'warning',
      port?: string,
    ) {
      const nodeId = readable ? call.node.id : undefined;
      const portId = readable ? port : undefined;
      const key = graphBuilderStringTupleKey(ruleId, id, nodeId ?? '', portId ?? '');
      findings.set(key, {
        key,
        graphId: id,
        nodeId,
        portId,
        ruleId,
        message: portId ? JSON.stringify(portId.slice(0, 160)) + ' — ' + message : message,
        severity,
      });
    }
    const impacted = new Set<NodeId>();
    const priorSites = new Map(previous.map((call) => [siteKey(call), call]));
    const sites = new Map(current.map((call) => [siteKey(call), call]));
    for (const old of previous) {
      if (old.state !== 'active' || !old.target) continue;
      const retained = sites.get(siteKey(old));
      if (retained?.state === 'active') continue;
      const reason = retained?.state ?? (current.some((c) => c.node.id === old.node.id) ? 'retargeted' : 'removed');
      report(old, 'changed-call', 'A previously active call was ' + reason + '. Check downstream behavior.');
    }
    for (const call of current) {
      const { node, target, state, kind } = call;
      const old = priorSites.get(siteKey(call));
      const existed = old?.state === 'active';
      const affectedTarget = target && affected.has(target);
      if (state !== 'active') {
        if (affectedTarget)
          report(call, 'inactive-call', 'A stored reference is ' + state + ' during normal runs.', 'info');
        continue;
      }
      const dynamic = kind === 'dynamic-via-callgraph' || kind === 'dynamic-tool';
      if (!affectedTarget && !edited.has(id) && old && !dynamic) continue;
      if (dynamic || kind === 'cross-project') {
        report(
          call,
          'unknown-call-target',
          'The target of this dynamic or external call cannot be checked statically.',
        );
        continue;
      }
      if (
        target &&
        (affectedTarget || !existed || !deepEqual(old.node.data, node.data)) &&
        (!after.index(id).topologyComplete || !after.index(target).topologyComplete)
      ) {
        report(
          call,
          'unverified-caller',
          'The call cannot be checked because its Data Bus wiring is invalid.',
          'error',
        );
        continue;
      }
      if (affectedTarget && Object.hasOwn(before.project.graphs, id) && before.index(id).nodesById.has(node.id)) {
        impacted.add(node.id);
        if (!old && node.type === 'delegateFunctionCall' && (node.data as { autoDelegate?: boolean }).autoDelegate)
          report(
            call,
            'new-tool-match',
            'A new graph now matches an existing tool call. Check the handler and its arguments.',
          );
      }
      // An existing caller outside the edit can acquire different effective
      // ports. Recheck only wires on changed ports, never its unrelated body.
      if (target && existed && edited.has(target) && !changed.includes(id)) {
        const status = recheck(call);
        if (status === 'incomplete')
          report(
            call,
            'unverified-caller',
            'The affected caller connection could not be checked. Restore the original interface or check the caller adapter.',
            'error',
          );
        if (status === 'broken')
          report(
            call,
            'caller-wire',
            'The new helper interface invalidates a caller connection. Restore the affected port or update the caller.',
            'error',
          );
      }
      const now = contract(after, call);
      const was = existed ? contract(before, old) : undefined;
      for (const [rule, issue] of now.failures) {
        if (deepEqual(was?.failures.get(rule), issue)) continue;
        report(call, rule.split(':')[0]!, issue.message, 'error', issue.portId);
      }
      for (const [port, binding] of now.bindings) {
        const risk = bindingRisk(was?.bindings.get(port), binding);
        if (risk) report(call, risk[0], risk[1], 'warning', port);
      }
      if (was && node.type === 'loopUntil' && !deepEqual(was.outputs, now.outputs))
        report(
          call,
          'loop-feedback',
          'The loop receives different outputs on the next iteration. Check the stopping condition and feedback inputs.',
        );
    }
    if (impacted.size) {
      const key = graphBuilderStringTupleKey('affected-caller', id);
      findings.set(key, {
        key,
        ruleId: 'affected-caller',
        graphId: id,
        severity: 'info',
        message:
          impacted.size +
          ' call site' +
          (impacted.size === 1 ? '' : 's') +
          ' may be affected directly or through another workflow. Check the caller results.',
      });
    }
  }
  return [...findings.values()];
}
