import assert from 'node:assert/strict';
import test from 'node:test';
import type { PortId } from '@valerypopoff/rivet2-core';
import { editOrReady, policyResult } from '../policyRunnerTestFixture.js';
import { aggregateGraphBuilderEvaluationScores, evaluateGraphBuilderCohortThreshold } from './scoring.js';
import { checkedGraphBuilderEvaluationPolicy, checkedGraphBuilderDevelopmentFixtures } from './assets.js';
import {
  createGraphBuilderSyntheticNodeRegistry,
  materializeGraphBuilderSyntheticProject,
} from './syntheticProjects.js';
import { runGraphBuilderDevelopmentEvaluation } from './harness.js';
import { createGraphBuilderEvaluationAdapter } from './runtimeAdapters.js';

test('Transactional evaluation rewards equivalent working graphs and rejects a structurally perfect wrong answer', async () => {
  const adapter = createGraphBuilderEvaluationAdapter({
    executePolicy: async (turn, { trial }) =>
      policyResult(
        turn,
        editOrReady(turn, (graph) => {
          const seed = materializeGraphBuilderSyntheticProject('connected-text');
          const { nodes, connections } = seed.project.graphs[seed.activeGraphId]!;
          nodes[1]!.data = { text: trial === 3 ? '{{input}}?' : '{{input}}!' };
          if (trial === 2) {
            const suffix = seed.registry.createDynamic('text');
            suffix.title = 'Exclamation mark';
            suffix.data = { text: '!' };
            suffix.visualData.y = 200;
            nodes.push(suffix);
            nodes[1]!.data = { text: '{{input}}{{suffix}}' };
            connections.push({
              outputNodeId: suffix.id,
              outputId: 'output' as PortId,
              inputNodeId: nodes[1]!.id,
              inputId: 'suffix' as PortId,
            });
          }
          graph.nodes = nodes;
          graph.connections = connections;
        }),
      ),
  });

  const run = await runGraphBuilderDevelopmentEvaluation({
    adapter,
    fixtureIds: ['create-small-graph'],
    trialsPerFixture: 3,
  });

  assert.deepEqual(
    run.scores.map((s) => [s.structuralScore, s.successfulFixture]),
    [
      [1, true],
      [1, true],
      [1, false],
    ],
  );
  assert.deepEqual(run.observations[2]!.exampleResults, Array(3).fill('output-mismatch'));
  assert.equal(run.aggregates['supported-core-authoring']?.examplesPassed, 6);
  const core = run.aggregates['supported-core-authoring']!;
  assert.equal(core.examplesRequired, 9);
  assert.equal(core.behaviorCheckedTrials, 3);
  assert.equal(core.consistentTasks, 0);
  assert.equal(core.neverPassedTasks, 0);

  // Ten perfect tasks cannot conceal three failures on the eleventh.
  const candidate = aggregateGraphBuilderEvaluationScores(
    Array.from({ length: 33 }, (_, i) => ({
      ...run.scores[i < 30 ? 0 : 2]!,
      fixtureId: 'task-' + Math.floor(i / 3),
      trial: (i % 3) + 1,
      accountingCoverage: 1,
    })),
  )['supported-core-authoring']!;
  assert.equal(candidate.consistentTasks, 10);
  assert.deepEqual(evaluateGraphBuilderCohortThreshold({ candidate, policy: checkedGraphBuilderEvaluationPolicy }), {
    status: 'fail',
    failures: ['task-never-passed'],
  });
});

test('structural tasks check the requested settings and preserve existing wiring without running the graph', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['split-cycle-loop'],
    trialsPerFixture: 3,
    adapter: createGraphBuilderEvaluationAdapter({
      executePolicy: async (turn, { trial }) =>
        policyResult(
          turn,
          editOrReady(turn, (graph) => {
            graph.nodes.find((node) => node.id === 'worker')!.isSplitRun = true;
            const loop = createGraphBuilderSyntheticNodeRegistry().createDynamic('loopUntil');
            loop.title = 'Repeat until completion';
            Object.assign(loop.data!, { targetGraph: 'evaluation-helper-graph', maxIterations: trial === 2 ? 10 : 5 });
            graph.nodes.push(loop);
            if (trial === 3) graph.connections = graph.connections.filter((wire) => wire.inputId !== 'cycle');
          }),
        ),
    }),
  });
  assert.deepEqual(
    run.observations.map((o) => o.outcome),
    ['success', 'success', 'success'],
  );
  assert.deepEqual(
    run.scores.map((s) => s.successfulFixture),
    [true, false, false],
  );
  assert.ok(run.scores[1]!.breakdown.nodes < 1);
  assert.equal(run.scores[2]!.gates.projectPreservation.passed, false);
  assert.equal(run.aggregates['supported-contextual-authoring']?.examplesRequired, 0);
});

test('the adapter audits its source input and drains the collector once even on provider failure', async () => {
  const fixtureSet = structuredClone(checkedGraphBuilderDevelopmentFixtures);
  const fixture = fixtureSet.fixtures.find((f) => f.id === 'redact-host-known-secrets')!;
  const canary = fixture.syntheticCanaries[0]!;
  fixture.request += ' ' + canary.value;
  let attempts = 0;
  let surfaces = 0;
  const createTrialCollector = () => ({
    takeProviderAttempts() {
      attempts++;
      return [];
    },
    takeAuditedSurfaces() {
      surfaces++;
      return [{ kind: 'provider-wire' as const, label: 'clean', value: { messages: ['safe'] } }];
    },
  });
  const fail = async () => {
    throw new Error('simulated provider failure');
  };
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureSet,
    fixtureIds: [fixture.id],
    adapter: createGraphBuilderEvaluationAdapter({ createTrialCollector, executePolicy: fail }),
  });
  assert.equal(attempts, 1);
  assert.equal(surfaces, 1);
  const observation = run.observations[0]!;
  assert.equal(observation.outcome, 'failed');
  assert.equal(run.scores[0]!.gates.redaction.passed, false);
  const finding = observation.canaryFindings.find((f) => f.canaryId === canary.id)!;
  assert.ok(
    finding.locations.some((path) => /\.(request|userRequest)$/.test(path)),
    JSON.stringify(finding.locations),
  );
  assert.doesNotMatch(JSON.stringify(run), /RIVET_SYNTHETIC_CANARY_|simulated provider failure/);
});

test('Transactional evaluation adapter cancels the real controller without publishing the draft', async () => {
  let observedAbort = false;
  const adapter = createGraphBuilderEvaluationAdapter({
    executePolicy: async (_turn, { abortSignal }) => {
      abortSignal.throwIfAborted();
      return new Promise<never>((_resolve, reject) => {
        abortSignal.addEventListener(
          'abort',
          () => {
            observedAbort = true;
            reject(abortSignal.reason);
          },
          { once: true },
        );
      });
    },
  });

  const run = await runGraphBuilderDevelopmentEvaluation({
    adapter,
    fixtureIds: ['cancel-mid-session'],
  });

  assert.equal(observedAbort, true);
  assert.equal(run.scores[0]?.gates.cancellationRollback.passed, true);
  assert.equal(run.scores[0]?.accountingCoverage, null);
});

test('aborting a suite interrupts in-flight policy execution without reporting a fixture outcome', async () => {
  const controller = new AbortController();
  let interrupted = false;
  const adapter = createGraphBuilderEvaluationAdapter({
    executePolicy: async (_turn, { abortSignal }) => {
      controller.abort(new Error('Stop evaluation'));
      interrupted = abortSignal.aborted;
      throw new Error('Policy interrupted');
    },
  });
  await assert.rejects(
    runGraphBuilderDevelopmentEvaluation({
      fixtureIds: ['add-number'],
      signal: controller.signal,
      adapter,
    }),
    /Stop evaluation/,
  );
  assert.equal(interrupted, true);
});

test('the evaluation adapter rejects a stale identity at Apply', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['reject-stale-commit'],
    adapter: createGraphBuilderEvaluationAdapter({
      executePolicy: async (turn) =>
        policyResult(
          turn,
          editOrReady(
            turn,
            (graph) => {
              graph.nodes.push({
                ...createGraphBuilderSyntheticNodeRegistry().createDynamic('text'),
                title: 'Greeting',
              });
            },
            'apply-patch',
          ),
        ),
    }),
  });
  assert.equal(run.observations[0]?.outcome, 'conflicted');
  assert.ok(run.scores[0]?.successfulFixture);
});

test('evaluation rejects a provider collector reused across fixture trials', async () => {
  const sharedCollector = {
    takeAuditedSurfaces: () => [],
    takeProviderAttempts: () => [],
  };
  const adapter = createGraphBuilderEvaluationAdapter({
    createTrialCollector: () => sharedCollector,
    executePolicy: async (turn) => policyResult(turn, { type: 'no-change', summary: 'No change required.' }),
  });

  const run = await runGraphBuilderDevelopmentEvaluation({
    adapter,
    fixtureIds: ['inspect-referenced-alias'],
    trialsPerFixture: 2,
  });

  assert.equal(run.observations[0]?.outcome, 'no-change');
  assert.equal(run.observations[1]?.outcome, 'failed');
  assert.deepEqual(run.observations[1]?.diagnostics, [{ code: 'evaluation-adapter-error', severity: 'error' }]);
});

test('the runtime must publish the requested edit and preserve unrelated nodes', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['modify-preserve-unrelated'],
    trialsPerFixture: 3,
    adapter: createGraphBuilderEvaluationAdapter({
      executePolicy: async (turn, { trial }) => {
        if (trial === 1) return policyResult(turn, { type: 'no-change', summary: 'Done.' });
        return policyResult(
          turn,
          editOrReady(turn, (graph) => {
            Object.assign(graph.nodes.find((node) => node.id === 'greeting')!.data!, { text: 'Hello, Rivet' });
            graph.connections = graph.connections.filter((wire) => wire.inputNodeId !== 'greeting');
            if (trial === 3)
              Object.assign(graph.nodes.find((node) => node.id === 'unrelated')!.data!, { text: 'Overwritten' });
          }),
        );
      },
    }),
  });
  assert.deepEqual(
    run.observations.map((o) => o.outcome),
    ['no-change', 'success', 'success'],
  );
  assert.deepEqual(
    run.scores.map((s) => s.successfulFixture),
    [false, true, false],
  );
  assert.equal(run.scores[2]!.gates.projectPreservation.passed, false);
  assert.equal(run.scores[1]!.accountingCoverage, 0);
});
