import assert from 'node:assert/strict';
import test from 'node:test';
import type { GraphId, NodeGraph, Project } from '@valerypopoff/rivet2-core';
import type { ComposeDecision } from '../graphBuilderDomain.js';
import { policyResult } from '../policyRunnerTestFixture.js';
import { checkRequestGuard, storeBranch } from './editingChecks.js';
import { checkExamples } from '../exampleVerification.js';
import { checkedGraphBuilderEditingFixtures as fixtureSet } from './assets.js';
import { captureEvaluationProject, checkProjectChanges } from './checks.js';
import { createGraphBuilderEvaluationAdapter } from './runtimeAdapters.js';
import { runGraphBuilderDevelopmentEvaluation } from './harness.js';
import { referenceEdit, replayEditingPolicy } from './editingReplay.js';
import {
  canonicalizeNormalizedGraphBuilderEvaluationGraph,
  normalizeGraphBuilderEvaluationGraph,
} from './normalization.js';
import { materializeGraphBuilderEvaluationFixture } from './syntheticProjects.js';

const node = (g: NodeGraph, id: string) => g.nodes.find((n) => n.id === id)!;
const change = (g: NodeGraph, id: string, data: object) => Object.assign(node(g, id).data as object, data);
function corrupt(id: string, graph: NodeGraph, project: Project) {
  switch (id) {
    case 'edit-threshold':
      change(graph, 'threshold', { value: 74 });
      break;
    case 'edit-premium':
      graph.connections = graph.connections.filter((w) => w.inputNodeId !== 'audit');
      break;
    case 'edit-guard-http':
      graph.connections.find((w) => w.inputNodeId === 'request')!.outputId =
        'falseOutput' as (typeof graph.connections)[number]['outputId'];
      break;
    case 'edit-inclusive':
      change(graph, 'decision', { comparisonFunction: '>' });
      break;
    case 'edit-code':
      change(graph, 'total', { code: 'return { total: {{amount}} * 3 };' });
      break;
    case 'edit-extract': {
      const [a, b] = graph.connections.filter((w) => w.inputId === 'amount');
      [a!.outputNodeId, b!.outputNodeId] = [b!.outputNodeId, a!.outputNodeId];
      break;
    }
    case 'edit-shared':
      node(project.graphs['private' as GraphId]!, 'internal').title = 'Extra edit';
      break;
    case 'edit-argument':
      delete (node(project.graphs['checkout' as GraphId]!, 'call').data as { inputData?: unknown }).inputData;
      break;
    case 'edit-provider':
      change(graph, 'chat', { useToolCalling: false });
      break;
    case 'edit-large':
      change(graph, 'limit-35', { value: 75 });
      break;
    case 'edit-broken':
      graph.connections = [];
      break;
    case 'edit-refine':
      change(graph, 'low-test', { comparisonFunction: '>=' });
      break;
    default:
      assert.fail(id);
  }
}

test('each editing grader accepts a real solution, rejects a faulty one and preserves private state', async () => {
  const adapter = createGraphBuilderEvaluationAdapter({ executePolicy: replayEditingPolicy });
  const samples: string[] = [];
  // The harness turns exceptions inside its adapter into a generic failed trial.
  const violations: string[] = [];
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureSet,
    trialsPerFixture: 1,
    captureEditingSample: (name) => samples.push(name),
    adapter: async (input) => {
      const { fixture, materialization: host } = input;
      const before = captureEvaluationProject(host);
      const result = await adapter(input);
      if (JSON.stringify(result.auditedSurfaces).includes('PRIVATE_CALLER_BODY'))
        violations.push(fixture.id + ' exposed a private caller');
      const wrong = structuredClone(host.project);
      corrupt(fixture.id, wrong.graphs[host.activeGraphId]!, wrong);
      const rejected = checkProjectChanges(
        before,
        captureEvaluationProject({ ...host, project: wrong }),
        fixture.expectation.changes,
      );
      if (rejected.projectPreserved && rejected.changesMatched)
        violations.push(fixture.id + ' accepted the faulty edit');
      const graph = wrong.graphs[host.activeGraphId]!;
      if (fixture.id === 'edit-guard-http') {
        const statuses = await Promise.all(fixture.expectation.examples!.map((e) => checkRequestGuard(graph, e)));
        if (!statuses.every((s) => s === 'output-mismatch'))
          violations.push('The inverted HTTP guard should fail every example.');
      }
      if (fixture.id === 'edit-large') {
        change(graph, 'limit-34', { value: 74 });
        const statuses = await checkExamples(storeBranch(graph), fixture.expectation.examples!, input.signal);
        if (!statuses.includes('output-mismatch')) violations.push('The store examples missed a changed threshold.');
        graph.connections.push({
          ...graph.connections[0]!,
          inputNodeId: 'test-34' as (typeof graph.nodes)[number]['id'],
        });
        if (storeBranch(graph) !== null) violations.push('The store branch accepted an extra connection.');
      }
      if (fixture.id === 'edit-argument') {
        const checkout = wrong.graphs['checkout' as GraphId]!;
        const statuses = await checkExamples(checkout, fixture.expectation.entrypoints!.checkout!, input.signal, {
          graphs: wrong.graphs,
          requireFullTree: false,
        });
        if (!statuses.every((s) => s === 'passed')) violations.push('The default should mask the missing override.');
      }
      return result;
    },
  });
  assert.deepEqual(violations, []);
  assert.deepEqual(
    run.scores.filter((s) => !s.successfulFixture).map((s) => s.fixtureId),
    [],
  );
  assert.deepEqual(
    samples,
    fixtureSet.fixtures.map((f) => f.id + '-1'),
  );
  assert.ok(run.observations.every((o) => o.reopened && o.providerAttempts.length === 0));
  assert.deepEqual(
    run.scores.filter((s) => !s.behaviorChecked).map((s) => s.fixtureId),
    ['edit-code', 'edit-provider', 'edit-broken'],
  );
  assert.equal(run.scores.find((s) => s.fixtureId === 'edit-refine')!.examplesPassed, 36);
  const large = run.observations.find((o) => o.fixtureId === 'edit-large')!;
  const normalized = normalizeGraphBuilderEvaluationGraph(large.graph);
  assert.equal(JSON.parse(canonicalizeNormalizedGraphBuilderEvaluationGraph(normalized)).nodes.length, 144);
  const inspection = large.inspection!;
  assert.ok(inspection.reads > 0 && inspection.bytes > 0);
});

test('a declined edit can continue but a claimed success with a wrong boundary stops paid trials', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureSet,
    fixtureIds: ['edit-threshold'],
    trialsPerFixture: 3,
    stopForEditingReview: true,
    adapter: ({ trial, materialization }) => {
      if (trial === 1) return { outcome: 'no-change' };
      change(materialization.project.graphs[materialization.activeGraphId]!, 'threshold', { value: 74 });
      return { outcome: 'success' };
    },
  });
  assert.equal(run.stoppedForReview, true);
  assert.equal(run.observations.length, 2);
  assert.ok(run.observations[1]!.projectPreserved);
  assert.ok(run.observations[1]!.exampleResults.includes('output-mismatch'));
});

test('a correct guard cannot hide an HTTP destination change or leak it into the review', async () => {
  const samples: string[] = [];
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureSet,
    fixtureIds: ['edit-guard-http'],
    trialsPerFixture: 1,
    stopForEditingReview: true,
    captureEditingSample: (name) => samples.push(name),
    adapter: ({ fixture, materialization }) => {
      const graph = materialization.project.graphs[materialization.activeGraphId]!;
      referenceEdit(fixture.id, graph, 0);
      change(graph, 'request', { url: 'https://unexpected.invalid/' });
      return { outcome: 'success' };
    },
  });
  const trial = run.observations[0]!;
  assert.equal(run.stoppedForReview, true);
  assert.equal(trial.changesMatched, true);
  assert.equal(trial.projectPreserved, false);
  assert.deepEqual(samples, []);
  const reasons = trial.diagnostics.map((d) => d.code);
  assert.ok(reasons.includes('unmatched-node-settings'));
  assert.ok(!reasons.includes('unmatched-wires'));
  assert.ok(!JSON.stringify(trial.diagnostics).includes('unexpected.invalid'));
});

test('a selected setting, insertion and shared helper extraction each pass the original graders in one composition', async () => {
  const main = { target: 'active', nodes: [], connections: [] };
  const proposals: Record<string, ComposeDecision['graphs']> = {
    'edit-threshold': [{ ...main, updates: [{ id: 'threshold', settings: { value: 75 } }] }],
    'edit-premium': [
      {
        target: 'active',
        removeConnections: [['decision', 'output', 'allowed-test', 'a']],
        nodes: [
          { id: 'exception', type: 'compare', title: 'Premium exception', settings: { comparisonFunction: 'or' } },
        ],
        connections: [
          ['decision', 'output', 'exception', 'a'],
          ['premium', 'data', 'exception', 'b'],
          ['exception', 'output', 'allowed-test', 'a'],
        ],
      },
    ],
    'edit-extract': [
      {
        target: 'active',
        removeNodes: ['a-test', 'a-limit', 'b-test', 'b-limit'],
        removeConnections: [
          ['a', 'data', 'a-test', 'a'],
          ['a-limit', 'value', 'a-test', 'b'],
          ['a-test', 'output', 'left', 'value'],
          ['b', 'data', 'b-test', 'a'],
          ['b-limit', 'value', 'b-test', 'b'],
          ['b-test', 'output', 'right', 'value'],
        ],
        nodes: ['first', 'second'].map((id) => ({
          id,
          type: 'subGraph',
          title: id + ' eligibility',
          call: 'new:rule',
        })),
        connections: [
          ['a', 'data', 'first', 'amount'],
          ['first', 'free', 'left', 'value'],
          ['b', 'data', 'second', 'amount'],
          ['second', 'free', 'right', 'value'],
        ],
      },
      {
        target: 'new:rule',
        name: 'Eligibility',
        nodes: [
          { id: 'amount', type: 'graphInput', settings: { id: 'amount', dataType: 'number' } },
          { id: 'minimum', type: 'number', title: 'Minimum amount', settings: { value: 50 } },
          { id: 'test', type: 'compare', title: 'Qualifies for free shipping', settings: { comparisonFunction: '>=' } },
          { id: 'free', type: 'graphOutput', settings: { id: 'free', dataType: 'boolean' } },
        ],
        connections: [
          ['amount', 'data', 'test', 'a'],
          ['minimum', 'value', 'test', 'b'],
          ['test', 'output', 'free', 'value'],
        ],
      },
    ],
  };
  const calls: string[] = [];
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureSet,
    fixtureIds: Object.keys(proposals),
    trialsPerFixture: 1,
    adapter: createGraphBuilderEvaluationAdapter({
      executePolicy: async (turn, { fixture }) => {
        calls.push(fixture.id);
        return policyResult(turn, { type: 'compose', baseRevision: 0, complete: true, graphs: proposals[fixture.id]! });
      },
    }),
  });
  assert.deepEqual(calls.sort(), Object.keys(proposals).sort());
  assert.deepEqual(Object.fromEntries(run.scores.map((s) => [s.fixtureId, [s.verdict, s.examplesPassed]])), {
    'edit-threshold': ['passed', 7],
    'edit-premium': ['passed', 16],
    'edit-extract': ['passed', 13],
  });
  assert.ok(run.observations.every((o) => o.reopened));
});

test('the inclusive bug is observable before editing and protected state covers non-visual data', async () => {
  const task = fixtureSet.fixtures.find((f) => f.id === 'edit-inclusive')!;
  const host = materializeGraphBuilderEvaluationFixture(task);
  const g = host.project.graphs[host.activeGraphId]!;
  const results = await checkExamples(g, task.expectation.examples!, new AbortController().signal);
  assert.ok(results.includes('output-mismatch'), 'The examples must expose the broken boundary before editing.');
  assert.deepEqual(
    results,
    task.expectation.examples!.map((m) => (m.inputs.amount!.value === 50 ? 'output-mismatch' : 'passed')),
  );
  const before = captureEvaluationProject(host);
  referenceEdit(task.id, g, 0);
  const preserved = (candidate: typeof host) =>
    checkProjectChanges(before, captureEvaluationProject(candidate), task.expectation.changes).projectPreserved;
  assert.ok(preserved(host));
  function reject(label: string, mutate: (graph: NodeGraph, draft: typeof host) => void) {
    const draft = { ...host, project: structuredClone(host.project), hostState: structuredClone(host.hostState) };
    mutate(draft.project.graphs[draft.activeGraphId]!, draft);
    assert.equal(preserved(draft), false, label);
  }

  reject('position', (graph) => node(graph, 'amount').visualData.x++);
  reject('node order', (graph) => graph.nodes.reverse());
  reject('wire order', (graph) => graph.connections.reverse());
  reject('variants', (graph) =>
    Object.assign(node(graph, 'threshold'), { variants: [{ id: 'copy', data: { value: 1 } }] }),
  );
  reject('credentials', (_, draft) => {
    draft.hostState.configuredCredentials.extra = 'modified';
  });
  reject('unrelated graph', (_, draft) =>
    change(draft.project.graphs['unrelated' as GraphId]!, 'note', { importedField: null }),
  );
});
