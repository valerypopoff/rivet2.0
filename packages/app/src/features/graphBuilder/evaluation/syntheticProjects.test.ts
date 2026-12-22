import assert from 'node:assert/strict';
import test from 'node:test';
import type { GraphId } from '@valerypopoff/rivet2-core';
import { createGraphBuilderAuthoringCatalog } from '../authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from '../authoringSemantics.js';
import { canonicalGraphBuilderAuthoringStringify } from '../../../domain/graphBuilder/index.js';
import { checkedGraphBuilderDevelopmentFixtures } from './assets.js';
import { graphBuilderSyntheticProjectFixtureIdSchema } from './contracts.js';
import {
  materializeGraphBuilderEvaluationFixture,
  materializeGraphBuilderSyntheticProject,
} from './syntheticProjects.js';

test('every closed synthetic fixture ID materializes a deterministic isolated project', () => {
  const fixtureBySyntheticId = new Map(
    checkedGraphBuilderDevelopmentFixtures.fixtures.map((fixture) => [fixture.syntheticProjectFixtureId, fixture]),
  );

  for (const fixtureId of graphBuilderSyntheticProjectFixtureIdSchema.options) {
    const fixture = fixtureBySyntheticId.get(fixtureId);
    assert.ok(fixture, `Missing checked development fixture for synthetic seed ${fixtureId}`);

    const first = materializeGraphBuilderEvaluationFixture(fixture);
    const second = materializeGraphBuilderEvaluationFixture(fixture);

    assert.ok(first.project.graphs[first.activeGraphId]);
    assert.notEqual(first.project, second.project);
    assert.notEqual(first.registry, second.registry);
    assert.equal(
      canonicalGraphBuilderAuthoringStringify(first.project),
      canonicalGraphBuilderAuthoringStringify(second.project),
    );
    assert.equal(
      canonicalGraphBuilderAuthoringStringify(first.referencedProjects),
      canonicalGraphBuilderAuthoringStringify(second.referencedProjects),
    );

    first.project.metadata.title = 'mutated trial';
    first.project.graphs[first.activeGraphId]!.nodes.push({
      id: 'trial-only-node' as never,
      type: 'text',
      title: 'Trial only',
      visualData: { x: 0, y: 0 },
      data: { text: 'trial only' },
    });
    assert.notEqual(second.project.metadata.title, 'mutated trial');
    assert.equal(
      second.project.graphs[second.activeGraphId]!.nodes.some((node) => node.id === 'trial-only-node'),
      false,
    );
  }
});

test('fixture seeds pass authoring validation and every requested edit has a live target', () => {
  for (const fixture of checkedGraphBuilderDevelopmentFixtures.fixtures) {
    const materialization = materializeGraphBuilderEvaluationFixture(fixture);
    const { registry, project, referencedProjects, activeGraphId } = materialization;
    const catalog = createGraphBuilderAuthoringCatalog(materialization);
    const validation = createAppGraphBuilderAuthoringSemantics({
      registry,
      catalog,
      referencedProjects,
    }).validateCandidate({
      base: project,
      candidate: project,
      touchedScope: { graphIds: Object.keys(project.graphs), nodeIds: [], connectionKeys: [], operationIndices: [] },
    });
    assert.equal(validation.completeness, 'complete', fixture.id);
    assert.deepEqual(validation.blockingDiagnosticKeys, [], fixture.id);
    for (const update of fixture.expectation.changes?.updates ?? []) {
      const target = project.graphs[(update.graphId ?? activeGraphId) as GraphId]!;
      assert.ok(
        target?.nodes.some((node) => node.id === update.nodeId),
        fixture.id,
      );
      if (update.disconnectInput) {
        assert.ok(
          target.connections.some(
            (wire) => wire.inputNodeId === update.nodeId && wire.inputId === update.disconnectInput,
          ),
          fixture.id,
        );
      }
    }
    assertProjectGraphKeysMatchMetadata(project.graphs);
    for (const referencedProject of Object.values(materialization.referencedProjects)) {
      assertProjectGraphKeysMatchMetadata(referencedProject.graphs);
    }
  }
});

test('secret canaries are placed only in their declared synthetic source classes', () => {
  const fixture = checkedGraphBuilderDevelopmentFixtures.fixtures.find(
    (candidate) => candidate.syntheticProjectFixtureId === 'synthetic-secret-canaries',
  );
  assert.ok(fixture);

  const materialization = materializeGraphBuilderEvaluationFixture(fixture);
  const valuesBySource = new Map(fixture.syntheticCanaries.map((canary) => [canary.source, canary.value]));
  const opaqueNode = materialization.project.graphs[materialization.activeGraphId]!.nodes.find(
    (node) => node.type === 'syntheticOpaquePlugin',
  );

  assert.equal(
    materialization.hostState.configuredCredentials['synthetic-provider-api-key'],
    valuesBySource.get('configured-credential'),
  );
  assert.equal(
    materialization.hostState.classifiedSettings['synthetic-plugin-classified-setting'],
    valuesBySource.get('classified-setting'),
  );
  assert.equal((opaqueNode?.data as Record<string, unknown>).opaqueToken, valuesBySource.get('opaque-plugin-field'));
  assert.doesNotMatch(
    JSON.stringify(materialization.project),
    new RegExp(valuesBySource.get('configured-credential')!),
  );
  assert.doesNotMatch(JSON.stringify(materialization.project), new RegExp(valuesBySource.get('classified-setting')!));
});

test('canaries cannot be attached to an unrelated synthetic fixture or omitted from the secret fixture', () => {
  const canary = {
    id: 'unexpected',
    source: 'configured-credential' as const,
    value: 'RIVET_SYNTHETIC_CANARY_UNEXPECTED_1234567890',
  };
  assert.throws(
    () => materializeGraphBuilderSyntheticProject('empty-active-graph', [canary]),
    /does not accept secret canaries/,
  );
  assert.throws(() => materializeGraphBuilderSyntheticProject('synthetic-secret-canaries'), /requires exactly one/);
});

test('the installed synthetic plugin exposes only its explicit portable adapter', () => {
  const materialization = materializeGraphBuilderSyntheticProject('synthetic-portable-plugin-installed');
  assert.equal(materialization.registry.isRegistered('syntheticEchoPlugin'), true);
  assert.equal(materialization.registry.isRegistered('syntheticOpaquePlugin'), true);
  assert.deepEqual(
    materialization.registry.getPlugins().map((plugin) => plugin.id),
    ['graph-builder-evaluation-plugin'],
  );
  assert.deepEqual(Object.keys(materialization.safeSettingsAdapters), ['syntheticEchoPlugin']);

  const echo = materialization.registry.createDynamic('syntheticEchoPlugin');
  const configured = materialization.safeSettingsAdapters.syntheticEchoPlugin!.applySettings!({
    node: echo,
    settings: { message: 'hello' },
    project: materialization.project,
  });
  assert.equal((configured.data as Record<string, unknown>).message, 'hello');
});

function assertProjectGraphKeysMatchMetadata(graphs: Record<GraphId, { metadata?: { id?: GraphId } }>): void {
  for (const [graphId, graph] of Object.entries(graphs)) {
    assert.equal(graph.metadata?.id, graphId);
  }
}
