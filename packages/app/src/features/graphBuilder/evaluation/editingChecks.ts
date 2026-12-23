import {
  IfNodeImpl,
  type IfNode,
  type PortId,
  analyzeCodeOutputs,
  getCodeOutputFields,
  prepareCodeOutputEdit,
  type ChartNode,
  type CodeNewNode,
  type GraphId,
  type NodeGraph,
  type Project,
} from '@valerypopoff/rivet2-core';
import type { GraphBuilderExample, GraphBuilderExampleResult } from '../exampleContracts.js';
import ts from 'typescript';
import { isEqual } from 'lodash-es';
import type { GraphBuilderEvaluationExpectation } from './contracts.js';

type Rewrite = NonNullable<NonNullable<GraphBuilderEvaluationExpectation['changes']>['rewrite']>;
type Edge = readonly [string, string, string, string];

function additions(before: NodeGraph, after: NodeGraph) {
  const existing = new Set(before.nodes.map((n) => n.id));
  return after.nodes.filter((n) => !existing.has(n.id));
}

function ordinary(n: ChartNode) {
  return !n.disabled && !n.isConditional && !n.isSplitRun;
}

// Remove only authorized differences from the two disposable snapshots.
// The ordinary preservation comparison then catches extra nodes, geometry,
// metadata, relative order, hidden changes and wrong or additional wires.
function consume(graph: NodeGraph, removed: ChartNode[], edges: Edge[]) {
  for (const [outputNodeId, outputId, inputNodeId, inputId] of edges) {
    const index = graph.connections.findIndex(
      (w) =>
        w.outputNodeId === outputNodeId &&
        w.outputId === outputId &&
        w.inputNodeId === inputNodeId &&
        w.inputId === inputId,
    );
    if (index < 0) return false;
    graph.connections.splice(index, 1);
  }
  graph.nodes = graph.nodes.filter((n) => !removed.includes(n));
  return true;
}

function codeEdit(before: NodeGraph, after: NodeGraph) {
  const original = before.nodes.find((n) => n.id === 'total') as CodeNewNode;
  const edited = after.nodes.find((n) => n.id === 'total') as CodeNewNode | undefined;
  if (!edited) return false;
  const code = edited.data.code;
  if (typeof code !== 'string') return false;
  const result = analyzeCodeOutputs(code);
  const samePorts = isEqual(getCodeOutputFields(original.data), getCodeOutputFields(edited.data));
  original.data = prepareCodeOutputEdit(original.data, { code });
  return result.valid && samePorts && doublesAmount(code);
}

// Inspect the expression without evaluating generated JavaScript. Parsing
// matters here, since stripping punctuation could turn a call into a value.
function doublesAmount(code: string) {
  const placeholder = '__rivet_amount__';
  if (code.includes(placeholder)) return false;
  const source = ts.createSourceFile('total.js', code.replaceAll('{{amount}}', placeholder), ts.ScriptTarget.Latest);
  const unwrap = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e);
  const statement = source.statements[0];
  if (
    !code.includes('{{amount}}') ||
    source.statements.length !== 1 ||
    !statement ||
    !ts.isReturnStatement(statement) ||
    !statement.expression
  )
    return false;
  const object = unwrap(statement.expression);
  if (!ts.isObjectLiteralExpression(object) || object.properties.length !== 1) return false;
  const field = object.properties[0]!;
  if (
    !ts.isPropertyAssignment(field) ||
    (!ts.isIdentifier(field.name) && !ts.isStringLiteral(field.name)) ||
    field.name.text !== 'total'
  )
    return false;
  const operation = unwrap(field.initializer);
  if (!ts.isBinaryExpression(operation)) return false;
  const a = unwrap(operation.left),
    b = unwrap(operation.right);
  const amount = (n: ts.Expression) => ts.isIdentifier(n) && n.text === placeholder;
  const two = (n: ts.Expression) => ts.isNumericLiteral(n) && Number(n.text) === 2;
  return operation.operatorToken.kind === ts.SyntaxKind.AsteriskToken
    ? (amount(a) && two(b)) || (two(a) && amount(b))
    : operation.operatorToken.kind === ts.SyntaxKind.PlusToken && amount(a) && amount(b);
}

function addArgument(base: Project, candidate: Project) {
  const before = base.graphs['helper' as GraphId]!;
  const after = candidate.graphs['helper' as GraphId]!;
  const [prefix, ...extra] = additions(before, after);
  if (!prefix || extra.length || !ordinary(prefix) || prefix.type !== 'graphInput') return false;
  const data = prefix.data as Record<string, unknown>;
  if (data.id !== 'prefix' || data.dataType !== 'string' || data.defaultValue !== 'Hello' || data.useDefaultValueInput)
    return false;
  const greeting = before.nodes.find((n) => n.id === 'greeting')!;
  Object.assign(greeting.data as object, { text: '{{prefix}} {{name}}' });
  const checkout = base.graphs['checkout' as GraphId]!.nodes.find((n) => n.id === 'call')!;
  Object.assign(checkout.data as object, { inputData: { prefix: { type: 'string', value: 'Hello' } } });
  return (
    consume(after, [prefix], [[prefix.id, 'data', 'greeting', 'prefix']]) &&
    consume(candidate.graphs['main' as GraphId]!, [], [['welcome', 'output', 'call', 'prefix']])
  );
}

export function newHelperIds(base: Project, candidate: Project) {
  return (Object.keys(candidate.graphs) as GraphId[]).filter((id) => !Object.hasOwn(base.graphs, id));
}

function extraction(base: Project, candidate: Project, before: NodeGraph, after: NodeGraph) {
  const [id, ...extra] = newHelperIds(base, candidate);
  if (!id || extra.length) return false;
  const helper = candidate.graphs[id]!;
  if (helper.metadata?.id !== id || !helper.nodes.every(ordinary)) return false;
  const ports = (type: string) =>
    helper.nodes
      .filter((n) => n.type === type)
      .map((n) => {
        const { id, dataType } = n.data as { id: string; dataType: string };
        return [id, dataType];
      });
  if (!isEqual(ports('graphInput'), [['amount', 'number']]) || !isEqual(ports('graphOutput'), [['free', 'boolean']]))
    return false;
  // Every new helper node must contribute to the result. No orphaned copy.
  const needed = new Set(helper.nodes.filter((n) => n.type === 'graphOutput').map((n) => n.id));
  for (const target of needed)
    for (const w of helper.connections) if (w.inputNodeId === target) needed.add(w.outputNodeId);
  if (helper.nodes.some((n) => !needed.has(n.id) || n.type === 'subGraph')) return false;
  const calls = additions(before, after);
  if (
    calls.length !== 2 ||
    calls.some((n) => {
      const data = n.data as Record<string, unknown>;
      return !ordinary(n) || n.type !== 'subGraph' || data.graphId !== id || data.targetProjectId || data.targetScope;
    })
  )
    return false;
  for (const [source, target] of [
    ['a', 'left'],
    ['b', 'right'],
  ] as const) {
    const call = calls.find((n) => after.connections.some((w) => w.outputNodeId === source && w.inputNodeId === n.id));
    const test = source + '-test',
      cut = source + '-limit';
    if (
      !call ||
      !consume(
        after,
        [call],
        [
          [source, 'data', call.id, 'amount'],
          [call.id, 'free', target, 'value'],
        ],
      ) ||
      !consume(
        before,
        before.nodes.filter((n) => n.id === test || n.id === cut),
        [
          [source, 'data', test, 'a'],
          [cut, 'value', test, 'b'],
          [test, 'output', target, 'value'],
        ],
      )
    )
      return false;
  }
  delete candidate.graphs[id];
  return true;
}

export function checkEditingRewrite(base: Project, candidate: Project, kind: Rewrite) {
  const id = 'main' as GraphId;
  const before = base.graphs[id]!,
    after = candidate.graphs[id]!;
  if (kind === 'code') return codeEdit(before, after);
  if (kind === 'argument') return addArgument(base, candidate);
  if (kind === 'extract') return extraction(base, candidate, before, after);

  if (kind === 'premium') {
    // Permit different small boolean networks. Retain the existing account
    // gate, audit branch and minimum. Check every combination at runtime.
    const nodes = additions(before, after);
    if (!nodes.length || nodes.some((n) => !ordinary(n) || !['compare', 'boolean', 'ifElse'].includes(n.type)))
      return false;
    const ids = new Set(nodes.map((n) => n.id));
    const wires = after.connections.filter((w) => ids.has(w.inputNodeId) || ids.has(w.outputNodeId));
    const needed = new Set(['allowed-test']);
    for (const target of needed) for (const w of wires) if (w.inputNodeId === target) needed.add(w.outputNodeId);
    if (!needed.has('decision') || !needed.has('premium') || nodes.some((n) => !needed.has(n.id))) return false;
    for (const w of wires) {
      if (!ids.has(w.inputNodeId) && !(w.inputNodeId === 'allowed-test' && w.inputId === 'a')) return false;
      if (
        !ids.has(w.outputNodeId) &&
        !(w.outputNodeId === 'premium' && w.outputId === 'data') &&
        !(w.outputNodeId === 'decision' && w.outputId === 'output')
      )
        return false;
    }
    after.connections = after.connections.filter((w) => !wires.includes(w));
    after.nodes = after.nodes.filter((n) => !ids.has(n.id));
    return consume(before, [], [['decision', 'output', 'allowed-test', 'a']]);
  }
  const [added, ...extra] = additions(before, after);
  if (!added || extra.length || !ordinary(added)) return false;
  return (
    added.type === 'if' &&
    consume(before, [], [['body', 'data', 'request', 'req_body']]) &&
    consume(
      after,
      [added],
      [
        ['body', 'data', added.id, 'value'],
        ['valid', 'data', added.id, 'if'],
        [added.id, 'output', 'request', 'req_body'],
      ],
    )
  );
}

// Offline synthetic fixture only. Probe the body supplied to the request
// using the real If implementation. Never instantiate the HTTP operation.
export async function checkRequestGuard(
  graph: NodeGraph,
  example: GraphBuilderExample,
): Promise<GraphBuilderExampleResult> {
  const body = graph.connections.find((w) => w.inputNodeId === 'request' && w.inputId === 'req_body');
  const guard = graph.nodes.find((n) => n.id === body?.outputNodeId);
  if (!body || guard?.type !== 'if' || !ordinary(guard)) return 'invalid-graph';
  const valueAt = (port: string) => {
    const wire = graph.connections.find((w) => w.inputNodeId === guard.id && w.inputId === port);
    return wire?.outputId === 'data' ? example.inputs[wire.outputNodeId] : undefined;
  };
  const condition = valueAt('if'),
    value = valueAt('value');
  if (!condition || !value) return 'boundary-mismatch';
  const result = await new IfNodeImpl(guard as IfNode).process({
    ['if' as PortId]: condition,
    ['value' as PortId]: value,
  });
  const sent = result[body.outputId];
  const correct =
    example.outputs.forwarded?.value === true
      ? isEqual(sent, example.inputs.body)
      : sent?.type === 'control-flow-excluded';
  return correct ? 'passed' : 'output-mismatch';
}

// The full 144-node fixture exceeds the local verifier limit. Inspect only
// this known independent branch and refuse to cut any dependencies.
export function storeBranch(graph: NodeGraph): NodeGraph | null {
  const ids = new Set(['amount-34', 'limit-34', 'test-34', 'store-34']);
  if (graph.connections.some((w) => ids.has(w.outputNodeId) !== ids.has(w.inputNodeId))) return null;
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => ids.has(n.id)),
    connections: graph.connections.filter((w) => ids.has(w.inputNodeId)),
  };
}
