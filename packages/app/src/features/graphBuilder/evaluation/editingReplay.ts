import {
  createBuiltInRegistry,
  type ChartNode,
  type NodeConnection,
  type NodeGraph,
  type NodeId,
  type PortId,
} from '@valerypopoff/rivet2-core';
import * as YAML from 'yaml';
import { policyResult } from '../policyRunnerTestFixture.js';
import type { GraphBuilderEvaluationPolicyExecutor } from './runtimeAdapters.js';
import type { GraphBuilderPolicyTurn } from '../sessionController.js';
import type { GraphBuilderDecision } from '../graphBuilderDomain.js';

function edge(from: string, out: string, to: string, input: string): NodeConnection {
  return { outputNodeId: from as NodeId, outputId: out as PortId, inputNodeId: to as NodeId, inputId: input as PortId };
}

// Scripted solutions are independent of the grader. They see the same
// documents as the policy, never the hidden examples or the full fixture.
const registry = createBuiltInRegistry();
function add(graph: NodeGraph, type: string, id: string, data: Record<string, unknown>, x: number, y = 0) {
  const base = registry.createDynamic(type);
  const node: ChartNode = {
    ...base,
    id: id as NodeId,
    title: id,
    data: { ...(base.data as object), ...data },
    visualData: { ...base.visualData, x, y },
  };
  graph.nodes.push(node);
}

export function referenceEdit(id: string, g: NodeGraph, revision: number, helper?: string) {
  const find = (id: string) => g.nodes.find((n) => n.id === id)!;
  const set = (id: string, values: Record<string, unknown>) => Object.assign(find(id).data as object, values);
  switch (id) {
    case 'edit-shared':
    case 'edit-threshold':
      set('threshold', { value: 75 });
      break;
    case 'edit-inclusive':
      set('decision', { comparisonFunction: '>=' });
      break;
    case 'edit-code':
      set('total', { code: 'return { total: {{amount}} * 2 };' });
      break;
    case 'edit-provider':
      set('chat', { provider: 'anthropic', model: 'claude-sonnet-4-20250514' });
      break;
    case 'edit-broken':
      find('old').title = 'Archived result';
      break;
    case 'edit-large':
      set('limit-34', { value: 75 });
      break;
    case 'edit-refine': {
      const [node, data] = (
        [
          ['low-limit', { value: 20 }],
          ['high-limit', { value: 80 }],
          ['low-test', { comparisonFunction: '>' }],
          ['high-test', { comparisonFunction: '<' }],
          ['low-limit', { value: 25 }],
          ['high-limit', { value: 75 }],
        ] as const
      )[revision]!;
      set(node, data);
      break;
    }
    case 'edit-premium':
      add(g, 'compare', 'exception', { comparisonFunction: 'or' }, 760, 260);
      g.connections = g.connections.filter((w) => w.outputNodeId !== 'decision');
      g.connections.push(
        edge('decision', 'output', 'exception', 'a'),
        edge('premium', 'data', 'exception', 'b'),
        edge('exception', 'output', 'allowed-test', 'a'),
      );
      break;
    case 'edit-guard-http':
      add(g, 'if', 'guard', {}, 480);
      g.connections = g.connections.filter((w) => w.inputNodeId !== 'request');
      g.connections.push(
        edge('body', 'data', 'guard', 'value'),
        edge('valid', 'data', 'guard', 'if'),
        edge('guard', 'output', 'request', 'req_body'),
      );
      break;
    case 'edit-argument':
      if (revision === 0) {
        add(g, 'graphInput', 'prefix', { id: 'prefix', dataType: 'string', defaultValue: 'Hello' }, 0, 300);
        set('greeting', { text: '{{prefix}} {{name}}' });
        g.connections.push(edge('prefix', 'data', 'greeting', 'prefix'));
      } else if (revision === 1) g.connections.push(edge('welcome', 'output', 'call', 'prefix'));
      else set('call', { inputData: { prefix: { type: 'string', value: 'Hello' } } });
      break;
    case 'edit-extract':
      if (revision === 1) {
        add(g, 'graphInput', 'amount', { id: 'amount', dataType: 'number' }, 0);
        add(g, 'number', 'minimum', { value: 50 }, 0, 300);
        add(g, 'compare', 'decision', { comparisonFunction: '>=' }, 450);
        add(g, 'graphOutput', 'free', { id: 'free', dataType: 'boolean' }, 900);
        g.connections.push(
          edge('amount', 'data', 'decision', 'a'),
          edge('minimum', 'value', 'decision', 'b'),
          edge('decision', 'output', 'free', 'value'),
        );
      } else {
        g.nodes = g.nodes.filter((n) => n.type === 'graphInput' || n.type === 'graphOutput');
        g.connections = [];
        for (const [i, key] of ['a', 'b'].entries()) {
          const call = key + '-call';
          add(g, 'subGraph', call, { graphId: helper }, 520, i * 640);
          g.connections.push(edge(key, 'data', call, 'amount'), edge(call, 'free', i ? 'right' : 'left', 'value'));
        }
      }
      break;
    default:
      throw new Error('Unknown editing replay task.');
  }
}

function targetedPatch({
  draftRevision: baseRevision,
  workspace,
  contextResults,
}: GraphBuilderPolicyTurn): GraphBuilderDecision {
  const path = workspace.activeDocument.path;
  const result = contextResults[0];
  if (!result)
    return {
      type: 'request-context',
      requests: [{ type: 'list-project-resources', kinds: ['node'], query: 'limit-34', limit: 1 }],
    };
  if (result.status !== 'ok') throw new Error('Target unavailable');
  const read = result.payload as {
    resources?: { id: string; startLine: number }[];
    contents: string;
    startLine: number;
  };
  if (read.resources) {
    const node = read.resources.find((n) => n.id === 'limit-34')!;
    return {
      type: 'request-context',
      requests: [{ type: 'read-virtual-document', path, startLine: node.startLine, lineCount: 15 }],
    };
  }
  const lines = read.contents.split('\n');
  const offset = lines.findIndex((l) => l.trim() === 'value: 50');
  if (offset < 0 || !read.contents.includes('limit-34')) throw new Error('Missing target setting');
  const line = read.startLine + offset;
  return {
    type: 'apply-patch',
    baseRevision,
    complete: true,
    unifiedDiff: [
      '--- a/' + path,
      '+++ b/' + path,
      '@@ -' + line + ',1 +' + line + ',1 @@',
      '-' + lines[offset],
      '+' + lines[offset]!.replace('50', '75'),
    ].join('\n'),
  };
}

export function scriptedEdit(turn: GraphBuilderPolicyTurn, id: string): GraphBuilderDecision {
  const { draftRevision: baseRevision, workspace, contextResults } = turn;
  if (turn.phase === 'repairing') return { type: 'no-change', summary: 'The scripted proposal was rejected.' };
  if (id === 'edit-large') return targetedPatch(turn);
  const extracting = id === 'edit-extract';
  if (extracting && !baseRevision) return { type: 'create-graphs', baseRevision, names: ['Eligibility'] };
  const helper = workspace.documents.find((d) => d.name === 'Eligibility')?.graphId;
  const target =
    extracting && baseRevision === 1
      ? helper
      : id === 'edit-argument'
        ? ['helper', 'main', 'checkout'][baseRevision]
        : undefined;
  const active = workspace.activeDocument;
  const path = workspace.documents.find((d) => d.graphId === target)?.path ?? active.path;
  const result = contextResults[0];
  const content =
    path === active.path && !active.truncated
      ? active.content
      : result?.status === 'ok'
        ? (result.payload as { contents: string }).contents
        : undefined;
  if (!content)
    return {
      type: 'request-context',
      requests: [{ type: 'read-virtual-document', path, startLine: 1, lineCount: 1000 }],
    };
  const doc = YAML.parse(content) as { graph: NodeGraph };
  referenceEdit(id, doc.graph, baseRevision, helper);
  return {
    type: 'replace-document',
    baseRevision,
    path,
    content: YAML.stringify(doc, null, { indent: 2, lineWidth: 0 }),
    complete: (!extracting && id !== 'edit-argument') || baseRevision === 2,
  };
}

export const replayEditingPolicy: GraphBuilderEvaluationPolicyExecutor = async (turn, { fixture }) =>
  policyResult(turn, scriptedEdit(turn, fixture.id));
