import assert from 'node:assert/strict';
import test from 'node:test';
import type { GraphId } from '@valerypopoff/rivet2-core';
import { createGraphBuilderAuthoringCatalog } from '../authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from '../authoringSemantics.js';
import { canonicalGraphBuilderAuthoringStringify } from '../../../domain/graphBuilder/index.js';
import { checkedGraphBuilderDevelopmentFixtures } from './assets.js';
import { editingSeedIds, graphBuilderSyntheticProjectFixtureIdSchema } from './contracts.js';
import {
  materializeGraphBuilderEvaluationFixture,
  materializeGraphBuilderSyntheticProject,
} from './syntheticProjects.js';

test('each synthetic seed is isolated, valid and contains every target required by its tasks', () => {
  const { fixtures } = checkedGraphBuilderDevelopmentFixtures;
  assert.deepEqual(
    new Set(fixtures.map((f) => f.syntheticProjectFixtureId)),
    new Set(
      graphBuilderSyntheticProjectFixtureIdSchema.options.filter((id) => !editingSeedIds.some((seed) => seed === id)),
    ),
  );
  // These are the only two inputs to materialization. Validate each distinct project once.
  const seeds = Map.groupBy(fixtures, (f) =>
    canonicalGraphBuilderAuthoringStringify([f.syntheticProjectFixtureId, f.syntheticCanaries]),
  );
  for (const tasks of seeds.values()) {
    const fixture = tasks[0]!;
    const materialization = materializeGraphBuilderEvaluationFixture(fixture);
    const { registry, project, referencedProjects, activeGraphId } = materialization;
    const other = materializeGraphBuilderEvaluationFixture(fixture);
    assert.ok(project.graphs[activeGraphId]);
    assert.notEqual(registry, other.registry);
    assert.notEqual(project.metadata, other.project.metadata);
    assert.notEqual(project.graphs[activeGraphId]!.nodes, other.project.graphs[activeGraphId]!.nodes);
    assert.deepEqual(project, other.project);
    assert.deepEqual(referencedProjects, other.referencedProjects);
    assert.deepEqual(materialization.hostState, other.hostState);

    const catalog = createGraphBuilderAuthoringCatalog(materialization);
    const validation = createAppGraphBuilderAuthoringSemantics({
      registry,
      catalog,
      referencedProjects,
    }).validateCandidate({
      base: project,
      candidate: project,
      changedGraphIds: Object.keys(project.graphs) as GraphId[],
    });
    assert.equal(validation.completeness, 'complete', fixture.id);
    assert.deepEqual(validation.blockingDiagnosticKeys, [], fixture.id);
    for (const task of tasks) {
      for (const update of task.expectation.changes?.updates ?? []) {
        const target = project.graphs[(update.graphId ?? activeGraphId) as GraphId]!;
        assert.ok(
          target?.nodes.some((node) => node.id === update.nodeId),
          task.id,
        );
        if (update.disconnectInput) {
          assert.ok(
            target.connections.some(
              (wire) => wire.inputNodeId === update.nodeId && wire.inputId === update.disconnectInput,
            ),
            task.id,
          );
        }
      }
    }
    assertProjectGraphKeysMatchMetadata(project.graphs);
    for (const referencedProject of Object.values(referencedProjects)) {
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
