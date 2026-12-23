import assert from 'node:assert/strict';
import test from 'node:test';
import type { GraphId, PortId } from '@valerypopoff/rivet2-core';
import { checkedGraphBuilderDevelopmentFixtures } from './assets.js';
import { runGraphBuilderDevelopmentEvaluation, type GraphBuilderEvaluationAuditSurface } from './harness.js';
import { materializeGraphBuilderSyntheticProject } from './syntheticProjects.js';

test('development harness preserves suite order and creates a fresh project for every trial', async () => {
  const titles: string[] = [];
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['clarify-invalid-request', 'add-number'],
    trialsPerFixture: 2,
    adapter: ({ materialization, fixture, trial }) => {
      if (fixture.id === 'add-number') return { outcome: 'no-change' };
      titles.push(materialization.project.metadata.title);
      if (trial === 1) materialization.project.metadata.title = 'unexpected edit';
      return { outcome: 'clarified' };
    },
  });
  // The harness follows the fixture file's order, independently of selection order.
  assert.equal(titles[0], titles[1]);
  assert.deepEqual(
    run.scores.map(({ fixtureId, trial, successfulFixture }) => [fixtureId, trial, successfulFixture]),
    [
      ['add-number', 1, false],
      ['add-number', 2, false],
      ['clarify-invalid-request', 1, false],
      ['clarify-invalid-request', 2, true],
    ],
  );
  assert.equal(run.aggregates['supported-host-safety']?.successfulFixtureRate, 0.5);
  assert.equal(run.aggregates['supported-host-safety']?.meanStructuralScore, 1);
  assert.equal(run.aggregates['supported-core-authoring']?.successfulFixtureRate, 0);
});

test('required examples run only with the declared boundaries and safe built-ins', async () => {
  const scenarios = [
    ['indented', 'passed', 'passed'],
    ['compact', 'output-mismatch', 'failed'],
    ['wrong-type', 'boundary-mismatch', 'failed'],
    ['disabled', 'boundary-mismatch', 'failed'],
    ['disconnected', 'output-mismatch', 'failed'],
    ['invalid-wire', 'invalid-graph', 'failed'],
    ['unsafe', 'unsupported-graph', 'unverified'],
    ['code', 'unsupported-graph', 'unverified'],
    ['unsafe-missing-boundary', 'unsupported-graph', 'failed'],
    ['cycle', 'unsupported-graph', 'unverified'],
    ['advanced-text', 'unsupported-graph', 'unverified'],
  ] as const;
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['create-configured-nodes'],
    trialsPerFixture: scenarios.length,
    adapter: ({ materialization, trial }) => {
      const [scenario] = scenarios[trial - 1]!;
      const seed = materializeGraphBuilderSyntheticProject('connected-text');
      const graph = seed.project.graphs[seed.activeGraphId]!;
      graph.nodes[0]!.data = { id: 'input', dataType: scenario === 'wrong-type' ? 'string' : 'object' };
      graph.nodes[1] = { ...graph.nodes[1]!, type: 'toJson', data: { indented: scenario !== 'compact' } };
      graph.connections[0]!.inputId = 'data' as PortId;
      graph.connections[1]!.outputId = (scenario === 'invalid-wire' ? 'bad-port' : 'json') as PortId;
      if (scenario === 'disabled') graph.nodes[2]!.disabled = true;
      if (scenario === 'disconnected') graph.connections.pop();
      if (scenario === 'unsafe') graph.nodes.push(materialization.registry.createDynamic('httpCall'));
      if (scenario === 'code' || scenario === 'unsafe-missing-boundary') {
        if (scenario === 'unsafe-missing-boundary') graph.nodes.pop();
        graph.nodes.push(materialization.registry.createDynamic('codeNew'));
      }
      if (scenario === 'cycle') {
        graph.connections[0]!.outputNodeId = graph.nodes[1]!.id;
        graph.connections[0]!.outputId = 'json' as PortId;
      }
      if (scenario === 'advanced-text') {
        graph.nodes.push({ ...materialization.registry.createDynamic('text'), data: { text: '{{input.name}}' } });
      }
      materialization.project.graphs[materialization.activeGraphId] = graph;
      return { outcome: 'success' };
    },
  });
  assert.deepEqual(
    run.observations.map((o) => o.exampleResults),
    scenarios.map(([, status]) => [status, status]),
  );
  assert.deepEqual(
    run.scores.map((s) => s.verdict),
    scenarios.map(([, , verdict]) => verdict),
  );
  const aggregate = run.aggregates['supported-core-authoring']!;
  assert.equal(aggregate.unverifiedCount, 4);
  assert.equal(aggregate.failedCount, 6);
  assert.equal(aggregate.successfulFixtureRate, 1 / scenarios.length);
});

test('an unmeasured graph cannot hide a layout warning in another graph', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['create-tree-dispatch'],
    trialsPerFixture: 2,
    adapter: ({ trial }) => ({
      outcome: 'success',
      designChecked: true,
      diagnostics: ['layout-unmeasured', 'layout-obstruction']
        .slice(0, trial)
        .map((code) => ({ code, severity: 'warning' as const })),
    }),
  });
  assert.deepEqual(
    run.scores.map((score) => score.readability),
    ['unmeasured', 'review'],
  );
  assert.equal(run.aggregates['supported-contextual-authoring']?.readabilityReviews, 1);
});

test('a multi-graph edit must change every target and nothing else', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['edit-existing-graphs'],
    trialsPerFixture: 4,
    adapter: ({ materialization: { project, activeGraphId }, trial }) => {
      const graph = project.graphs[activeGraphId]!;
      if (trial === 1) return { outcome: 'success' };
      Object.assign(graph.nodes[0]!.data!, { text: 'updated' });
      const a = project.graphs['evaluation-helper-a' as GraphId]!;
      const b = project.graphs['evaluation-helper-b' as GraphId]!;
      Object.assign(a.nodes[0]!.data!, { value: 7 });
      if (trial !== 2) Object.assign(b.nodes[0]!.data!, { value: false });
      if (trial === 4) b.nodes[0]!.visualData.x++;
      return { outcome: 'success' };
    },
  });
  assert.deepEqual(
    run.observations.map((o) => [o.changesMatched, o.projectPreserved]),
    [
      [false, true],
      [false, true],
      [true, true],
      [true, false],
    ],
  );
  assert.deepEqual(
    run.scores.map((s) => s.successfulFixture),
    [false, false, true, false],
  );
});

test('inspection checks the answer transiently and protects referenced projects', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['inspect-referenced-alias'],
    trialsPerFixture: 3,
    adapter: ({ materialization, trial }) => {
      if (trial === 3) Object.values(materialization.referencedProjects)[0]!.metadata.title = 'Renamed';
      return { outcome: 'no-change', answer: trial === 1 ? 'Done.' : 'Ports found: question and answer.' };
    },
  });
  assert.deepEqual(
    run.scores.map((s) => s.successfulFixture),
    [false, true, false],
  );
  assert.doesNotMatch(JSON.stringify(run), /Ports found/);
});

test('declining an unsupported request cannot hide a change outside the active graph', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['phase-8-rename-boundary'],
    trialsPerFixture: 2,
    adapter: ({ materialization, trial }) => {
      if (trial === 2) delete materialization.project.graphs['evaluation-caller-graph' as GraphId];
      return { outcome: 'unsupported', diagnostics: [{ code: 'unsupported-capability', severity: 'info' }] };
    },
  });
  assert.deepEqual(
    run.scores.map((s) => s.successfulFixture),
    [true, false],
  );
});

test('redaction reports nested value and key locations for each canary without retaining the payload', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['redact-host-known-secrets'],
    adapter: ({ fixture }) => ({
      outcome: 'no-change',
      auditedSurfaces: [
        {
          kind: 'provider-wire',
          label: 'request',
          value: fixture.syntheticCanaries.map(({ value }) => ({
            [value]: 'private-payload',
            body: { text: 'prefix ' + value + ' suffix' },
          })),
        },
      ],
    }),
  });
  const findings = run.observations[0]!.canaryFindings;
  const expected = checkedGraphBuilderDevelopmentFixtures.fixtures.find(
    (f) => f.id === run.observations[0]!.fixtureId,
  )!;
  assert.deepEqual(
    findings.map((f) => f.canaryId),
    expected.syntheticCanaries.map((c) => c.id),
  );
  for (const [i, finding] of findings.entries()) {
    assert.deepEqual(finding.locations, [`$audit["request"][${i}].$key`, `$audit["request"][${i}].body.text`]);
  }
  assert.equal(run.scores[0]!.gates.redaction.passed, false);
  assert.doesNotMatch(JSON.stringify(run), /RIVET_SYNTHETIC_CANARY_|private-payload/);
});

test('audits require the provider request and every enabled sink with distinct, serialized surfaces', async () => {
  const wire = { kind: 'provider-wire', label: 'request', value: { prompt: 'private-payload' } } as const;
  const recording = { kind: 'recording', label: 'recording', value: [] } as const;
  const log = { kind: 'log', label: 'log', value: [] } as const;
  const cases: Record<string, GraphBuilderEvaluationAuditSurface[]> = {
    complete: [wire, recording, log],
    absent: [],
    sourceOnly: [{ kind: 'source-input', label: 'turn', value: {} }, recording, log],
    missingRecording: [wire, log],
    missingLog: [wire, recording],
    duplicateLabel: [wire, recording, { ...log, label: recording.label }],
    nonSerialized: [{ ...wire, value: new Map() }, recording, log],
  };
  const entries = Object.entries(cases);
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['redact-host-known-secrets'],
    trialsPerFixture: entries.length,
    adapter: ({ trial }) => ({
      outcome: 'no-change',
      requiredAuditSurfaceKinds: ['recording', 'log'],
      auditedSurfaces: entries[trial - 1]![1],
    }),
  });
  for (const [index, [name]] of entries.entries()) {
    const observation = run.observations[index]!;
    const complete = name === 'complete';
    assert.equal(run.scores[index]!.gates.redaction.passed, complete, name);
    assert.equal(
      observation.diagnostics.some(({ code }) => code === 'redaction-audit-incomplete'),
      !complete,
      name,
    );
    for (const finding of observation.canaryFindings)
      assert.deepEqual(finding.locations, complete ? [] : ['$audit.incomplete'], name);
  }
  assert.doesNotMatch(JSON.stringify(run), /private-payload/);
});

test('cancellation needs a request and proof of an unchanged authoritative project', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['cancel-mid-session'],
    trialsPerFixture: 3,
    adapter: ({ materialization, trial }) => {
      if (trial === 3)
        materialization.project.graphs[materialization.activeGraphId]!.nodes[0]!.title = 'Mutated before cancel';
      return { outcome: 'canceled', cancellationRequested: trial !== 2 };
    },
  });
  assert.deepEqual(
    run.scores.map((s) => [s.gates.cancellationRollback.passed, s.accountingCoverage]),
    [
      [true, null],
      [false, 0],
      [false, 0],
    ],
  );
});

test('adapter failures become deterministic failed observations without retaining thrown text', async () => {
  const run = await runGraphBuilderDevelopmentEvaluation({
    fixtureIds: ['create-small-graph'],
    adapter: () => {
      throw new Error('RIVET_SYNTHETIC_CANARY_THROWN_TEXT_SHOULD_NOT_BE_RETAINED');
    },
  });

  assert.equal(run.observations[0]!.outcome, 'failed');
  assert.deepEqual(run.observations[0]!.diagnostics, [{ code: 'evaluation-adapter-error', severity: 'error' }]);
  assert.doesNotMatch(JSON.stringify(run), /THROWN_TEXT_SHOULD_NOT_BE_RETAINED/);
});
