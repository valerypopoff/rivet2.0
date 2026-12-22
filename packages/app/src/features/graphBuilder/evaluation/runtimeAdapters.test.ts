import assert from 'node:assert/strict';
import test from 'node:test';
import type { PortId } from '@valerypopoff/rivet2-core';
import { editOrReady, policyResult } from '../policyRunnerTestFixture.js';
import { checkedGraphBuilderDevelopmentFixtures } from './assets.js';
import {
  createGraphBuilderSyntheticNodeRegistry,
  materializeGraphBuilderSyntheticProject,
} from './syntheticProjects.js';
import { runGraphBuilderDevelopmentComparison } from './comparison.js';
import { runGraphBuilderDevelopmentEvaluation, type GraphBuilderEvaluationAdapterInput } from './harness.js';
import {
  createHardenedLegacyGraphBuilderEvaluationAdapter,
  createPlanBGraphBuilderEvaluationAdapter,
} from './runtimeAdapters.js';

test('Transactional evaluation rewards equivalent working graphs and rejects a structurally perfect wrong answer', async () => {
  const adapter = createPlanBGraphBuilderEvaluationAdapter({
    executePolicy: async (turn, { trial }) =>
      policyResult(
        turn,
        editOrReady(turn, (graph) => {
          const seed = materializeGraphBuilderSyntheticProject('connected-text');
          const { nodes, connections } = seed.project.graphs[seed.activeGraphId]!;
          nodes[1]!.data = { text: trial === 3 ? '{{input}}?' : '{{input}}!' };
          if (trial === 2) {
            const suffix = seed.registry.createDynamic('text');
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
    resultSlot: 'plan-b',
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
  assert.equal(run.aggregates['plan-b']['supported-core-authoring']?.examplesPassed, 6);
  assert.equal(run.aggregates['plan-b']['supported-core-authoring']?.examplesRequired, 9);
});

test('structural tasks check the requested settings and preserve existing wiring without running the graph', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['split-cycle-loop'],
    resultSlot: 'plan-b',
    trialsPerFixture: 3,
    adapter: createPlanBGraphBuilderEvaluationAdapter({
      executePolicy: async (turn, { trial }) =>
        policyResult(
          turn,
          editOrReady(turn, (graph) => {
            graph.nodes.find((node) => node.id === 'worker')!.isSplitRun = true;
            const loop = createGraphBuilderSyntheticNodeRegistry().createDynamic('loopUntil');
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
  assert.equal(run.aggregates['plan-b']['supported-contextual-authoring']?.examplesRequired, 0);
});

test('both adapters audit their source input and drain the collector once even on provider failure', async () => {
  const fixtureSet = structuredClone(checkedGraphBuilderDevelopmentFixtures);
  const fixture = fixtureSet.fixtures.find((f) => f.id === 'redact-host-known-secrets')!;
  const canary = fixture.syntheticCanaries[0]!;
  fixture.request += ' ' + canary.value;
  const attempts: string[] = [];
  const surfaces: string[] = [];
  const createTrialCollector = ({ resultSlot }: GraphBuilderEvaluationAdapterInput) => ({
    takeProviderAttempts() {
      attempts.push(resultSlot);
      return [];
    },
    takeAuditedSurfaces() {
      surfaces.push(resultSlot);
      return [{ kind: 'provider-wire' as const, label: 'clean', value: { messages: ['safe'] } }];
    },
  });
  const fail = async () => {
    throw new Error('simulated provider failure');
  };
  const comparison = await runGraphBuilderDevelopmentComparison({
    fixtureSet,
    fixtureIds: [fixture.id],
    hardenedLegacyAdapter: createHardenedLegacyGraphBuilderEvaluationAdapter({
      createTrialCollector,
      executeAgent: fail,
    }),
    planBAdapter: createPlanBGraphBuilderEvaluationAdapter({ createTrialCollector, executePolicy: fail }),
  });
  assert.deepEqual(attempts.sort(), ['hardened-legacy', 'plan-b']);
  assert.deepEqual(surfaces.sort(), ['hardened-legacy', 'plan-b']);
  for (const run of [comparison.hardenedLegacy, comparison.planB]) {
    const observation = run.observations[0]!;
    assert.equal(observation.outcome, 'failed');
    assert.equal(run.scores[0]!.gates.redaction.passed, false);
    const finding = observation.canaryFindings.find((f) => f.canaryId === canary.id)!;
    assert.ok(
      finding.locations.some((path) => /\.(request|userRequest)$/.test(path)),
      JSON.stringify(finding.locations),
    );
    assert.doesNotMatch(JSON.stringify(run), /RIVET_SYNTHETIC_CANARY_|simulated provider failure/);
  }
});

test('Transactional evaluation adapter cancels the real controller without publishing the draft', async () => {
  let observedAbort = false;
  const adapter = createPlanBGraphBuilderEvaluationAdapter({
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
    resultSlot: 'plan-b',
    fixtureIds: ['cancel-mid-session'],
  });

  assert.equal(observedAbort, true);
  assert.equal(run.scores[0]?.gates.cancellationRollback.passed, true);
  assert.equal(run.scores[0]?.accountingCoverage, null);
});

test('aborting a suite interrupts in-flight policy execution without reporting a fixture outcome', async () => {
  const controller = new AbortController();
  let interrupted = false;
  const adapter = createPlanBGraphBuilderEvaluationAdapter({
    executePolicy: async (_turn, { abortSignal }) => {
      controller.abort(new Error('Stop evaluation'));
      interrupted = abortSignal.aborted;
      throw new Error('Policy interrupted');
    },
  });
  await assert.rejects(
    runGraphBuilderDevelopmentEvaluation({
      resultSlot: 'plan-b',
      fixtureIds: ['add-number'],
      signal: controller.signal,
      adapter,
    }),
    /Stop evaluation/,
  );
  assert.equal(interrupted, true);
});

test('both evaluation adapters reject a stale identity at Apply', async () => {
  const comparison = await runGraphBuilderDevelopmentComparison({
    fixtureIds: ['reject-stale-commit'],
    planBAdapter: createPlanBGraphBuilderEvaluationAdapter({
      executePolicy: async (turn) =>
        policyResult(
          turn,
          editOrReady(
            turn,
            (graph) => {
              graph.nodes.push(createGraphBuilderSyntheticNodeRegistry().createDynamic('text'));
            },
            'apply-patch',
          ),
        ),
    }),
    hardenedLegacyAdapter: createHardenedLegacyGraphBuilderEvaluationAdapter({
      executeAgent: async ({ externalFunctions, onUserEvent }) => {
        await externalFunctions.createNode!({} as never, 'text');
        onUserEvent.finalMessage?.({ type: 'string', value: 'Created a Text node.' });
      },
    }),
  });
  for (const run of [comparison.hardenedLegacy, comparison.planB]) {
    assert.equal(run.observations[0]?.outcome, 'conflicted');
    assert.ok(run.scores[0]?.successfulFixture);
  }
});

test('as-shipped legacy cannot be synthesized from the hardened runtime', async () => {
  let invoked = false;
  const adapter = createHardenedLegacyGraphBuilderEvaluationAdapter({
    executeAgent: async () => {
      invoked = true;
    },
  });

  const run = await runGraphBuilderDevelopmentEvaluation({
    adapter,
    resultSlot: 'as-shipped-legacy',
    fixtureIds: ['inspect-referenced-alias'],
  });

  assert.equal(invoked, false);
  assert.equal(run.observations[0]?.outcome, 'failed');
  assert.deepEqual(run.observations[0]?.diagnostics, [{ code: 'evaluation-adapter-error', severity: 'error' }]);
});

test('evaluation rejects a provider collector reused across fixture trials', async () => {
  const sharedCollector = {
    takeAuditedSurfaces: () => [],
    takeProviderAttempts: () => [],
  };
  const adapter = createHardenedLegacyGraphBuilderEvaluationAdapter({
    createTrialCollector: () => sharedCollector,
    executeAgent: async (execution) => {
      execution.onUserEvent.finalMessage?.({
        type: 'string',
        value: 'No change required.',
      });
    },
  });

  const run = await runGraphBuilderDevelopmentEvaluation({
    adapter,
    resultSlot: 'hardened-legacy',
    fixtureIds: ['inspect-referenced-alias'],
    trialsPerFixture: 2,
  });

  assert.equal(run.observations[0]?.outcome, 'no-change');
  assert.equal(run.observations[1]?.outcome, 'failed');
  assert.deepEqual(run.observations[1]?.diagnostics, [{ code: 'evaluation-adapter-error', severity: 'error' }]);
});

test('both runtimes must publish the requested edit and preserve unrelated nodes', async () => {
  let legacyTrial = 0;
  const comparison = await runGraphBuilderDevelopmentComparison({
    fixtureIds: ['modify-preserve-unrelated'],
    trialsPerFixture: 3,
    hardenedLegacyAdapter: createHardenedLegacyGraphBuilderEvaluationAdapter({
      executeAgent: async ({ externalFunctions, onUserEvent }) => {
        legacyTrial++;
        if (legacyTrial !== 1) {
          await externalFunctions.disconnectNodes!({} as never, {
            sourceNodeId: 'input',
            sourcePortId: 'data',
            destNodeId: 'greeting',
            destPortId: 'input',
          });
          await externalFunctions.editNode!({} as never, 'greeting', 'text', 'Hello, Rivet');
          if (legacyTrial === 3) await externalFunctions.editNode!({} as never, 'unrelated', 'text', 'Overwritten');
        }
        onUserEvent.finalMessage?.({ type: 'string', value: 'Done.' });
      },
    }),
    planBAdapter: createPlanBGraphBuilderEvaluationAdapter({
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
  for (const run of [comparison.hardenedLegacy, comparison.planB]) {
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
  }
  assert.ok(
    comparison.thresholds['supported-core-authoring'].failures.includes('provider-accounting-coverage-below-threshold'),
  );
});
